import { FRAME_WGSL, ATMO_CORE_WGSL, NOISE_WGSL } from './common.js';
import { TIDE_STATE_STUB } from './celestial.js';
import { SKY_RENDER_FUNCS } from './sky.js';
import { CLOUD_SHADOW_BINDINGS } from './clouds.js';
import { STREET_FIELD_RANGE_M, STREET_FIELD_EDGE_M } from '../town-streets.js';
import { LAND_CRATER_PIT } from './land-craters.js';
import { GROUND_DETAIL_RENDER } from './ground-detail.js';
import { SHADOW_FRAME, LAND_CLOTH_SHADOW } from './shadows.js';
import { CONTINUUM_CORE_WGSL } from '../continuum-core.js';
import { RAIN_SURFACE_WGSL } from './rain-surface.js';
import { ssrBindingsWGSL } from './ssr.js';
import { GEOLOGY_UNPACK_WGSL } from '../geology.js';

// Procedurals need their sampling rate in material coordinates, just as image
// textures need mip/anisotropic footprints. See pbr-book.org/4ed/Textures_and_Materials/Texture_Sampling_and_Antialiasing.
// Derivatives are supplied by the caller before material-dependent branches.
export const TERRAIN_FILTERING = /* wgsl */ `
fn landMaterialFootprint(dx:vec2f,dy:vec2f)->f32{
  // Frobenius norm bounds the longest axis of the pixel's material footprint,
  // including oblique/sheared projections; max(length(dx),length(dy)) can miss it.
  return sqrt(dot(dx,dx)+dot(dy,dy));
}
fn landMaterialFootprint3(dx:vec3f,dy:vec3f)->f32{
  return sqrt(dot(dx,dx)+dot(dy,dy));
}
fn landDetailWeight(cellWidth:f32)->f32{
  // A lattice cell needs several pixels. Remove its contrast before Nyquist;
  // multiplying a fully aliased sample by a distant world-metre fade is too late.
  return 1.0-smoothstep(0.125,0.5,cellWidth);
}
fn landFilteredNoise(p:vec2f,cellWidth:f32)->f32{
  let weight=landDetailWeight(cellWidth);
  if(weight<=0.0){return 0.0;}
  return gnoise(p)*weight; // Gradient noise has zero mean.
}
fn landFilteredFissure(p:vec2f,cellWidth:f32,inner:f32,outer:f32)->f32{
  // Thresholding noise introduces much finer features than the lattice itself.
  // Fade crack contrast at its own width, never threshold already-faded noise
  // (which would turn every unresolved cell into a dark crack). Unresolved crack
  // contrast returns to the registered material colour, not a darkened plateau.
  let weight=landDetailWeight(cellWidth/max(outer-inner,0.001));
  if(weight<=0.0){return 0.0;}
  return (1.0-smoothstep(inner,outer,abs(gnoise(p))))*weight;
}
// Loose stones of uneven size: each jittered cell has its own tone (x) and a dark gap to
// its nearest neighbour (y). One hash per cell supplies jitter, tone and size, and the
// four closest cells are enough to search for this bounded jitter.
fn landStones(p:vec2f)->vec2f{
  let base=vec2i(floor(p-.5));
  var nearest=9.0;var second=9.0;var tone=0.0;
  for(var j=0;j<2;j++){for(var i=0;i<2;i++){
    let cell=base+vec2i(i,j);
    let h=pcgHash(u32(cell.x)*1664525u+pcgHash(u32(cell.y)+1013904223u));
    let offset=vec2f(cell)+.5+(vec2f(f32(h&255u),f32((h>>8u)&255u))/255.0-.5)*.8-p;
    let r=sqrt(dot(offset,offset))*(.72+f32(h>>24u)/255.0*.56);
    if(r<nearest){second=nearest;nearest=r;tone=f32((h>>16u)&255u)/127.5-1.0;}else if(r<second){second=r;}
  }}
  return vec2f(tone,clamp((second-nearest)*2.6,0.0,1.0));
}
// A paving stone: its tone, and how well inside it this point lies, from 0 in a joint to 1 on its
// flat top. The stones are those of landStones, but every neighbour is searched, so a street shows no
// seam where two cells of the lattice disagree about the nearest stone, and a stone's edge is a narrow
// rounded arris and not a slope that runs to its middle.
fn landSetts(p:vec2f)->vec2f{
  let base=vec2i(floor(p));
  var nearest=9.0;var second=9.0;var tone=0.0;
  for(var j=-1;j<2;j++){for(var i=-1;i<2;i++){
    let cell=base+vec2i(i,j);
    let h=pcgHash(u32(cell.x)*1664525u+pcgHash(u32(cell.y)+1013904223u));
    let offset=vec2f(cell)+.5+(vec2f(f32(h&255u),f32((h>>8u)&255u))/255.0-.5)*.8-p;
    let r=sqrt(dot(offset,offset))*(.72+f32(h>>24u)/255.0*.56);
    if(r<nearest){second=nearest;nearest=r;tone=f32((h>>16u)&255u)/127.5-1.0;}else if(r<second){second=r;}
  }}
  return vec2f(tone,smoothstep(0.0,0.62,(second-nearest)*2.6));
}
// 4-step bounded Parallax Occlusion Mapping offset over the cobblestone sett lattice (zero discard).
fn landSettsPOMOffset(p:vec2f,vTanXZ:vec2f,pomDepth:f32)->vec2f{
  var curOff=vec2f(0.0);
  for(var cs=0;cs<4;cs++){
    let hCob=landSetts((p+curOff)*3.4).y;
    let layerH=1.0-(f32(cs)+0.5)*0.25;
    if(hCob<layerH){curOff-=vTanXZ*(pomDepth*0.25);}
  }
  return curOff;
}
// Three stone sizes, turned against each other so no lattice shows. The two finer sizes
// track the pixel footprint: grit up close, talus far away. Anchored to the world so
// nothing swims; the crossfade hides each change of size.
fn landScreeOctaves(p:vec2f,cell:f32,blend:f32)->vec2f{
  let q=vec2f(p.x*.8-p.y*.6,p.x*.6+p.y*.8)/cell;
  let fine=mix(landStones(q),landStones(vec2f(p.x*.6+p.y*.8,p.y*.6-p.x*.8)/(cell*2.0)+vec2f(37.1,11.3)),blend);
  let large=landStones(vec2f(p.x*.28-p.y*.96,p.x*.96+p.y*.28)/(cell*5.0)+vec2f(5.3,71.9));
  return vec2f(fine.x*.62+large.x*.38,min(fine.y,large.y+.25));
}
// Tone, gap and stone size in metres. Sharp projection weights mean most pixels pay for
// one plane, and every plane is world-true, so a steep face cannot stretch the pattern.
fn landScree(p:vec3f,n:vec3f,width:f32)->vec3f{
  let scale=max(0.0,log2(max(width,.0001)*3.0/.06));
  let level=floor(scale);let blend=scale-level;
  let cell=.06*pow(2.0,level);
  let w0=pow(abs(n),vec3f(8.0));let w=w0/max(dot(w0,vec3f(1.0)),.0001);
  var sum=vec2f(0.0);
  if(w.x>.04){sum+=w.x*landScreeOctaves(p.zy,cell,blend);}
  if(w.y>.04){sum+=w.y*landScreeOctaves(p.xz,cell,blend);}
  if(w.z>.04){sum+=w.z*landScreeOctaves(p.xy,cell,blend);}
  return vec3f(sum,cell*(1.0+blend));
}
// Ground cover for any region, from the patterns of real volcanic and temperate hills:
// olive grass and dark shrub on the gentler ground, pink-tan soil where it thins, and
// red-brown rock on steep faces. The region's own imagery decides how much shows: green
// or tan ground keeps its colour under light mottling, while pale, hueless ground, which
// says nothing about what is there, takes the cover almost entirely. Returns the colour,
// with grass cover in the alpha for the stone layer.
fn landGroundCover(source:vec3f,slope:f32,cliff:f32,patchA:f32,patchB:f32,grain:f32,fine:f32,altitude:f32,exposed:f32,detailedImage:bool)->vec4f{
  let top=max(source.r,max(source.g,source.b));
  let saturation=(top-min(source.r,min(source.g,source.b)))/max(top,.02);
  let greenness=(source.g-max(source.r,source.b))/max(top,.02);
  let hueless=1.0-smoothstep(.1,.3,saturation);
  let saltLimit=smoothstep(1.5,6.0,altitude);
  // Warm golden-ochre desert sand & sun-baked terracotta reg (R clearly above G and much above B in linear light):
  // never overwrite arid desert sand with European olive grass or dark scrub cover!
  let aridSand=smoothstep(0.055,0.165,(source.r-source.g)/max(top,0.02))*smoothstep(0.32,0.58,(source.r-source.b)/max(top,0.02))*smoothstep(0.09,0.22,source.r);
  // Pitch decides, whatever the imagery says: turf slips off a slope steeper than about 35 degrees.
  let barePitch=smoothstep(.16,.34,slope+patchA*.07+patchB*.09+grain*.05+fine*.05);
  let grass=smoothstep(-.12,.3,.56+greenness*2.0+patchA*.4+patchB*.62+grain*.5+fine*.22-slope*.95)*(1.0-cliff)*saltLimit*(1.0-barePitch)*(1.0-aridSand*0.97);
  let shrub=smoothstep(.20,.48,patchA*.72+patchB*.38+fine*.32+greenness*.34-slope*.18)*grass*.86;
  let leaf=mix(vec3f(.036,.056,.018),vec3f(.078,.108,.030),smoothstep(-.4,.4,patchB+patchA*.4+grain*.4+fine*.25));
  let soil=mix(vec3f(.13,.078,.058),vec3f(.19,.13,.07),smoothstep(-.3,.3,patchB-patchA*.4+fine*.2));
  let desertSoil=mix(vec3f(.32,.215,.092),vec3f(.48,.335,.148),smoothstep(-.4,.4,patchB+grain*.45+fine*.2));
  let rockHue=mix(vec3f(.045,.022,.019),vec3f(.085,.07,.057),smoothstep(-.3,.35,patchA+grain*.5+fine*.3));
  let aridRock=mix(vec3f(.18,.115,.068),vec3f(.28,.195,.118),smoothstep(-.3,.35,patchA+grain*.4+fine*.2));
  let outcrop=max(cliff,smoothstep(.26,.46,slope+patchA*.2+grain*.12+fine*.1));
  let cover=mix(mix(mix(soil,desertSoil,aridSand),mix(rockHue,aridRock,aridSand),outcrop),mix(leaf,vec3f(.014,.028,.01),shrub),grass);
  // Keep the imagery's ridges and gullies as light and dark within the cover.
  let shape=clamp(pow(dot(source,vec3f(.3,.59,.11))/.14,.3),.72,1.18);
  return vec4f(mix(source,cover*shape,max(mix(select(.38,.2,detailedImage),.96,hueless),barePitch*select(.92,.6,detailedImage))*exposed*(1.0-aridSand*0.58)),grass);
}
fn landFilteredBump(n:vec3f,dx:vec3f,dy:vec3f,hx:f32,hy:f32)->vec3f{
  let sx=cross(dy,n);let sy=cross(n,dx);let det=dot(dx,sx);
  let area=length(cross(dx,dy));
  // Smooth vertex normals can become nearly tangent to a steep triangle. That
  // ill-conditioned inverse must not amplify tiny residual height differences.
  let confidence=smoothstep(0.08,0.25,abs(det)/max(area,0.000000000001));
  let gradient=(hx*sx+hy*sy)/max(abs(det),max(area*0.08,0.000000000001))*sign(det);
  return normalize(n-clamp(gradient,vec3f(-0.42),vec3f(0.42))*confidence);
}
fn landFilteredWave(p:vec3f,dx:vec3f,dy:vec3f,axis:vec3f,phase:f32)->f32{
  let cyclesPerPixel=length(vec2f(dot(dx,axis),dot(dy,axis)))/6.28318530718;
  let weight=landDetailWeight(cyclesPerPixel);
  if(weight<=0.0){return 0.0;}
  return sin(dot(p,axis)+phase)*weight;
}
fn landFilteredCourse(coord:f32,coordDx:f32,coordDy:f32,sharpness:f32)->f32{
  let stepPerPixel=length(vec2f(coordDx,coordDy))*max(sharpness,1.0);
  let w1=landDetailWeight(stepPerPixel);
  if(w1<=0.0){return 0.0;}
  let w2=landDetailWeight(stepPerPixel*2.0);
  let a=coord*6.28318530718;
  return 0.68*cos(a)*w1+0.32*cos(a*2.0)*w2;
}
`;

// These are actual production material functions, also exercised with synthetic
// registered imagery by the native GPU regression. No lighting/exposure changes.
export const TERRAIN_NEAR_MATERIAL = /* wgsl */ `
fn landNearImageConfidence(uv:vec2f,alpha:f32)->f32 {
  return select(0.0,smoothstep(.95,.995,alpha),all(uv>=vec2f(0))&&all(uv<=vec2f(1)));
}
fn landNearImage(p:vec2f,dx:vec2f,dy:vec2f)->vec4f {
  let uv=(p-nearTerrain.domain.xy)/nearTerrain.domain.z+.5;
  let sample=textureSampleGrad(nearAlbedo,landSampler,uv,dx/nearTerrain.domain.z,dy/nearTerrain.domain.z);
  return vec4f(pow(sample.rgb,vec3f(2.2)),landNearImageConfidence(uv,sample.a));
}
fn landNearRockImage(p:vec2f,dx:vec3f,dy:vec3f)->vec4f {
  let uv=(p-nearTerrain.domain.xy)/nearTerrain.domain.z+.5;
  // A cliff's overhead footprint collapses vertically. Use the complete surface
  // footprint, including the changing landward normal, and a stable 4m colour
  // seed. Angular rock detail uses surface coordinates below, not this photo.
  let metres=sqrt(dot(dx,dx)+dot(dy,dy));
  let texels=f32(textureDimensions(nearAlbedo).x)/nearTerrain.domain.z;
  let lod=log2(max(metres*texels,4.0*texels));
  let sample=textureSampleLevel(nearAlbedo,landSampler,uv,max(lod,0.0));
  return vec4f(pow(sample.rgb,vec3f(2.2)),landNearImageConfidence(uv,sample.a));
}
fn landNearFillMissing(selected:vec4f,seed:vec4f)->vec4f {
  // Keep colour and confidence associated until the final coarse fallback.
  // Mixing coarse RGB first would retain photographed sea even after a fully
  // qualified dry seed is found for the missing portion.
  let added=(1.0-selected.a)*seed.a;let confidence=selected.a+added;
  return vec4f((selected.rgb*selected.a+seed.rgb*added)/max(confidence,.0001),confidence);
}
fn landNearDryFallback(p:vec2f,dx:vec3f,dy:vec3f)->vec4f {
  // Only invalid raised pixels reach this bounded search. Flat retained coarse
  // cells can have no useful horizontal normal; their dry source still exists
  // nearby. Search nearest rings without inferring land from RGB hue.
  var selected=vec4f(0);
  for(var ring=0u;ring<3u;ring++){
    let radius=8.0*f32(1u<<ring);
    let a=landNearRockImage(p+vec2f(radius,0),dx,dy);
    let b=landNearRockImage(p-vec2f(radius,0),dx,dy);
    let c=landNearRockImage(p+vec2f(0,radius),dx,dy);
    let d=landNearRockImage(p-vec2f(0,radius),dx,dy);
    let total=a.a+b.a+c.a+d.a;
    let confidence=max(max(a.a,b.a),max(c.a,d.a));
    let colour=(a.rgb*a.a+b.rgb*b.a+c.rgb*c.a+d.rgb*d.a)/max(total,.0001);
    selected=landNearFillMissing(selected,vec4f(colour,confidence));
    if(selected.a>=.995){break;}
  }
  return selected;
}
fn landNearColour(coarse:vec3f,world:vec3f,n:vec3f,dx:vec3f,dy:vec3f,nx:vec3f,ny:vec3f,drySupport:f32)->vec3f {
  let uv=(world.xz-nearTerrain.domain.xy)/nearTerrain.domain.z+.5;
  let edge=min(min(uv.x,uv.y),min(1.0-uv.x,1.0-uv.y))*nearTerrain.domain.z;
  let raised=world.y>0.0;
  if(edge<=0.0||(!raised&&drySupport<=.95)){return coarse;}
  let fine=landNearImage(world.xz,dx.xz,dy.xz);
  // Keep the independent fine survey's actual diffuse colour. Normalizing it
  // against its 8m mip would reintroduce the coarse image's pale coastal strip.
  var selected=fine;
  let steep=smoothstep(.25,.65,1.0-max(n.y,0.0));
  if(steep>0.0||(raised&&fine.a<.995&&length(n.xz)>.001)){
    let horizontal=max(length(n.xz),.001);let outward=n.xz/horizontal;
    let inland=-outward;
    let inlandX=-(nx.xz-outward*dot(outward,nx.xz))/horizontal;
    let inlandY=-(ny.xz-outward*dot(outward,ny.xz))/horizontal;
    // Search the nearest confidently dry landward patch, never project the
    // geographic image around a vertical axis or use opaque WMS surf as rock.
    let a=landNearRockImage(world.xz+inland*8.0,dx+vec3f(inlandX.x,0,inlandX.y)*8.0,dy+vec3f(inlandY.x,0,inlandY.y)*8.0);
    let b=landNearRockImage(world.xz+inland*16.0,dx+vec3f(inlandX.x,0,inlandX.y)*16.0,dy+vec3f(inlandY.x,0,inlandY.y)*16.0);
    let c=landNearRockImage(world.xz+inland*32.0,dx+vec3f(inlandX.x,0,inlandX.y)*32.0,dy+vec3f(inlandY.x,0,inlandY.y)*32.0);
    let weights=vec3f(a.a,(1.0-a.a)*b.a,(1.0-a.a)*(1.0-b.a)*c.a);
    let confidence=dot(weights,vec3f(1));
    let rock=(a.rgb*weights.x+b.rgb*weights.y+c.rgb*weights.z)/max(confidence,.0001);
    selected=landNearFillMissing(selected,vec4f(rock,confidence));
    selected=vec4f(mix(selected.rgb,rock,steep*confidence),selected.a);
  }
  if(raised&&selected.a<.995){selected=landNearFillMissing(selected,landNearDryFallback(world.xz,dx,dy));}
  // A coarse-retained raised vertex can have no fine height support. That is a
  // geometry/provenance issue, not permission to skip available dry imagery.
  let support=select(smoothstep(.95,.995,drySupport),1.0,raised);
  return mix(coarse,selected.rgb,smoothstep(0.0,32.0,edge)*support*selected.a);
}
// Only neutral material coordinates rotate with the surface. The registered
// image above remains geographic XZ, with a separately chosen dry cliff seed.
fn landOrientedDetail(p:vec3f,n:vec3f,dx:vec3f,dy:vec3f,frequency:f32)->f32 {
  let an=abs(n);
  var uv=p.xz;var ddx=dx.xz;var ddy=dy.xz;
  if(an.x>an.y&&an.x>=an.z){uv=p.zy;ddx=dx.zy;ddy=dy.zy;}
  else if(an.z>an.y){uv=p.xy;ddx=dx.xy;ddy=dy.xy;}
  return landFilteredNoise(uv*frequency,landMaterialFootprint(ddx,ddy)*frequency);
}
fn landOrientedJoint(p:vec3f,n:vec3f,dx:vec3f,dy:vec3f)->f32 {
  let an=abs(n);
  var uv=p.xz;var ddx=dx.xz;var ddy=dy.xz;
  if(an.x>an.y&&an.x>=an.z){uv=p.zy;ddx=dx.zy;ddy=dy.zy;}
  else if(an.z>an.y){uv=p.xy;ddx=dx.xy;ddy=dy.xy;}
  return landFilteredFissure(uv*1.35,landMaterialFootprint(ddx,ddy)*1.35,.025,.11);
}
fn landNearStrata(p:vec3f,dx:vec3f,dy:vec3f)->f32 {
  // A bounded authored material relief, not a claim of surveyed rock bedding.
  // Analytic phase derivatives remove the entire zero-mean signal unresolved.
  let axis=vec3f(.11,5.2,.08);
  let width=length(vec2f(dot(dx,axis),dot(dy,axis)))/6.28318530718;
  return sin(dot(p,axis))*landDetailWeight(width);
}
`;

export const TERRAIN_NEAR_HEIGHT = /* wgsl */ `
struct NearLand {domain:vec4f,grid:vec4f};
fn landNearContains(p:vec2f)->bool {
  let uv=(p-nearTerrain.domain.xy)/nearTerrain.domain.z+0.5;
  return nearTerrain.domain.w>0.5&&all(uv>=vec2f(0))&&all(uv<=vec2f(1));
}
fn landNearHeight(p:vec2f)->f32 {
  let uv=clamp((p-nearTerrain.domain.xy)/nearTerrain.domain.z+0.5,vec2f(0),vec2f(1));
  let side=u32(nearTerrain.grid.x);let limit=vec2i(i32(side)-1);
  let q=uv*vec2f(limit);let i=min(vec2i(floor(q)),max(limit-1,vec2i(0)));let f=q-vec2f(i);
  let next=min(i+1,limit);let a=nearElevation[u32(i.y)*side+u32(i.x)];
  let b=nearElevation[u32(i.y)*side+u32(next.x)];let c=nearElevation[u32(next.y)*side+u32(i.x)];let d=nearElevation[u32(next.y)*side+u32(next.x)];
  return select(d+(1.0-f.x)*(c-d)+(1.0-f.y)*(b-d),a+f.x*(b-a)+f.y*(c-a),f.x+f.y<=1.0);
}
`;
export const LAND_SAMPLING = TERRAIN_NEAR_HEIGHT + /* wgsl */ `
struct Land { domain:vec4f };
fn landHeight(p:vec2f)->f32 {
  let nearMode=nearTerrain.domain.w;
  let uv=(p-LAND.domain.xy)/LAND.domain.z+0.5;
  let outDist=length(max(vec2f(0.0),abs(uv-vec2f(0.5))-vec2f(0.5)));
  var rOut=1.0;
  if(nearMode<-0.5 && outDist>0.001){
    let ruv=(p-nearTerrain.domain.xy)/nearTerrain.domain.z+0.5;
    rOut=length(max(vec2f(0.0),abs(ruv-vec2f(0.5))-vec2f(0.5)));
    if(rOut>=0.45){return -120.0;}
  }else if(outDist>1.25){return -120.0;}
  let useNear=landNearContains(p)||(nearMode<-0.5 && outDist>0.001);
  var hNear=0.0;
  if(useNear){
    hNear=landNearHeight(p);
    if(nearMode>0.5||outDist>=0.04){return select(hNear,mix(hNear,-120.0,smoothstep(0.0,0.4,rOut)),nearMode<-0.5);}
  }
  let q=clamp(uv,vec2f(0.0),vec2f(1.0))*vec2f(textureDimensions(elevation)-1u);
  let i=vec2i(floor(q));let f=fract(q);let limit=vec2i(textureDimensions(elevation))-1;
  let hSample=mix(mix(textureLoad(elevation,i,0).r,textureLoad(elevation,min(i+vec2i(1,0),limit),0).r,f.x),
    mix(textureLoad(elevation,min(i+vec2i(0,1),limit),0).r,textureLoad(elevation,min(i+vec2i(1,1),limit),0).r,f.x),f.y);
  if(useNear){return mix(hSample,hNear,smoothstep(0.0,0.04,outDist));}
  return mix(hSample,-120.0,smoothstep(0.0,1.15,outDist));
}
`;

// How the coast shapes the sea, baked per texel by coastal-field.js: shelter along the swell, the
// fetch to the nearest land to windward, and the smoothed seabed with its slope.
export const COASTAL_FIELD_SIZE = 1024;
export const COASTAL_FIELD_SPAN_M = 12288;
export const COASTAL_FIELD_TILE_TEXELS = 64;
const COASTAL_FETCH_LIMIT_M = 1800;
const COASTAL_FIELD_TEXEL_M = COASTAL_FIELD_SPAN_M / COASTAL_FIELD_SIZE;
export const COASTAL_FIELD_BAKE = FRAME_WGSL + TIDE_STATE_STUB + /* wgsl */ `
@group(0) @binding(0) var<uniform> F:Frame;
@group(0) @binding(1) var<uniform> LAND:Land;
@group(0) @binding(2) var elevation:texture_2d<f32>;
@group(0) @binding(3) var<uniform> nearTerrain:NearLand;
@group(0) @binding(4) var<storage,read> nearElevation:array<f32>;
@group(0) @binding(5) var<storage,read> tiles:array<vec4f>;
@group(0) @binding(6) var shelterOut:texture_storage_2d<rgba16float,write>;
@group(0) @binding(7) var slopeOut:texture_storage_2d<rgba16float,write>;
` + LAND_SAMPLING + /* wgsl */ `
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) id:vec3u){
  let tile=tiles[id.z];
  // Tiles bake directly in unshifted terrain coordinates so worldOffset sliding never invalidates cached shelter/slope tiles.
  let texelM=${COASTAL_FIELD_SPAN_M}.0/f32(textureDimensions(shelterOut).x);
  let p=tile.xy+(vec2f(id.xy)+0.5)*texelM;
  let at=vec2i(tile.zw)+vec2i(id.xy);
  let tideY=seaLevel();
  let bed=landHeight(p);
  if(bed-tideY<=-58.0){
    textureStore(shelterOut,at,vec4f(1.0,1.0,bed,bed));
    textureStore(slopeOut,at,vec4f(bed,0.0,0.0,0.0));
    return;
  }
  let windProp=normalize(F.windP[0].xy+vec2f(1e-5,0.0));
  let swellProp=select(windProp,vec2f(cos(F.windP[0].w),sin(F.windP[0].w)),abs(F.windP[0].w)>0.1);
  let upSwell=-swellProp;
  let sideSwell=vec2f(-upSwell.y,upSwell.x);
  let dir0=upSwell;
  let dirL=normalize(upSwell+sideSwell*0.32);
  let dirR=normalize(upSwell-sideSwell*0.32);
  let steps=array<f32,8>(36.0,85.0,165.0,280.0,450.0,700.0,1080.0,1620.0);
  var transC=1.0;
  var transL=1.0;
  var transR=1.0;
  var fetchDist=${COASTAL_FETCH_LIMIT_M}.0;
  for(var i=0u;i<8u;i++){
    let d=steps[i];
    let bC=smoothstep(-0.35,1.15,landHeight(p+dir0*d)-tideY);
    let bL=smoothstep(-0.35,1.15,landHeight(p+dirL*d)-tideY);
    let bR=smoothstep(-0.35,1.15,landHeight(p+dirR*d)-tideY);
    if(bC>0.35 && fetchDist>d){fetchDist=d;}
    transC*=1.0-bC*0.92;
    transL*=1.0-bL*0.88;
    transR*=1.0-bR*0.88;
  }
  let hE=landHeight(p+vec2f(16.0,0.0));
  let hW=landHeight(p-vec2f(16.0,0.0));
  let hN=landHeight(p+vec2f(0.0,16.0));
  let hS=landHeight(p-vec2f(0.0,16.0));
  let bedNear=0.2*(bed+hE+hW+hN+hS);
  var bedSmooth=bedNear;
  var gx=(hE-hW)/32.0;
  var gz=(hN-hS)/32.0;
  if(bedNear>-36.0){
    let hE2=landHeight(p+vec2f(44.0,0.0));
    let hW2=landHeight(p-vec2f(44.0,0.0));
    let hN2=landHeight(p+vec2f(0.0,44.0));
    let hS2=landHeight(p-vec2f(0.0,44.0));
    bedSmooth=0.52*bedNear+0.12*(hE2+hW2+hN2+hS2);
    gx=0.50*gx+0.50*(hE2-hW2)/88.0;
    gz=0.50*gz+0.50*(hN2-hS2)/88.0;
  }
  var gFine=length(vec2f(gx,gz));
  if(bedNear>-22.0 && bedNear<14.0){
    let hEf=landHeight(p+vec2f(5.0,0.0));
    let hWf=landHeight(p-vec2f(5.0,0.0));
    let hNf=landHeight(p+vec2f(0.0,5.0));
    let hSf=landHeight(p-vec2f(0.0,5.0));
    gFine=max(gFine,length(vec2f(hEf-hWf,hNf-hSf))/10.0);
  }
  textureStore(shelterOut,at,vec4f(clamp(0.50*transC+0.25*transL+0.25*transR,0.0,1.0),fetchDist/${COASTAL_FETCH_LIMIT_M}.0,bed,bedNear));
  textureStore(slopeOut,at,vec4f(bedSmooth,gx,gz,gFine));
}
`;

// Visual shore response, nearshore wave shoaling/breaking, 3D curling lips, rock clapotis, backwash & sediment plumes.
export const COASTAL_WAVE_CORE = /* wgsl */ `
@group(2) @binding(0) var coastalShelter:texture_2d<f32>;
@group(2) @binding(1) var coastalSlope:texture_2d<f32>;
@group(2) @binding(2) var coastalSampler:sampler;
struct CoastalWindowData { bounds: vec4f, shift: vec4f };
@group(2) @binding(3) var<uniform> coastalWindowU: CoastalWindowData;
struct CoastalWaveState {
  swellScale: f32,
  chopScale: f32,
  breakFoam: f32,
  dispOffset: vec3f,
  extraSlope: vec2f,
  shoreDir: vec2f,
  refractWeight: f32,
  bed: f32,
  curlPhase: f32,
  swashFlow: f32,
  rockImpact: f32,
  sediment: f32,
  rockFactor: f32,
};
fn coastalWaveState(p:vec2f)->CoastalWaveState{
  // Beyond the baked window lies open water. The rim fades so tiles coming into range never show.
  let offset=abs(p-coastalWindowU.bounds.xy);
  let inside=1.0-smoothstep(coastalWindowU.bounds.z-1500.0,coastalWindowU.bounds.z-800.0,max(offset.x,offset.y));
  let uv=(p-coastalWindowU.shift.xy)/${COASTAL_FIELD_SPAN_M}.0;
  let tideY=seaLevel();
  let shelter=textureSampleLevel(coastalShelter,coastalSampler,uv,0.0);
  let bed=mix(-120.0,shelter.z-tideY,inside);
  if(bed<=-58.0){
    return CoastalWaveState(1.0,1.0,0.0,vec3f(0.0),vec2f(0.0),vec2f(1.0,0.0),0.0,bed,0.0,0.0,0.0,0.0,0.0);
  }
  let slope=textureSampleLevel(coastalSlope,coastalSampler,uv,0.0);
  // Shelter fades in with depth. Deep water is stored as open sea, and the two must meet without an edge.
  let rawTransmit=mix(1.0,shelter.x,inside*smoothstep(-58.0,-24.0,bed));
  let fetchDist=mix(1.0,shelter.y,inside)*${COASTAL_FETCH_LIMIT_M}.0;
  let bedNear=mix(-120.0,shelter.w-tideY,inside);
  let bedSmooth=mix(-120.0,slope.x-tideY,inside);
  let gx=slope.y*inside;
  let gz=slope.z*inside;
  let windProp=normalize(F.windP[0].xy+vec2f(1e-5,0.0));
  let swellProp=select(windProp,vec2f(cos(F.windP[0].w),sin(F.windP[0].w)),abs(F.windP[0].w)>0.1);
  let swellHs=select(1.2,F.cascL[1].z,F.cascL[1].w>1.0);
  let swellLen=clamp(select(95.0,F.cascL[1].w,F.cascL[1].w>1.0),30.0,300.0);
  let windSpeed=F.windP[0].z;
  let windHs=0.14*clamp(windSpeed,0.0,24.0);
  let hsTotal=clamp(sqrt(swellHs*swellHs+windHs*windHs),0.0,4.5);
  let gLen=length(vec2f(gx,gz));
  let gFine=max(gLen,slope.w*inside);
  // shoreDir points up-slope (cross-shore toward land); tangDir points along-shore (parallel to depth contours).
  let shoreDir=select(swellProp,vec2f(gx,gz)/max(gLen,1e-4),gLen>0.0015);
  let onshoreAlign=clamp(dot(swellProp,shoreDir)*0.75+0.45,0.0,1.0);
  // Iribarren surf-similarity split: gentle slopes spill/plunge into curling beach barrels;
  // steep slopes/cliffs (gFine > 0.20) surge & crash vertically with clapotis boil and spray plumes.
  let iribarren=gFine/sqrt(max(hsTotal/max(swellLen,30.0),0.003));
  let beachFactor=1.0-smoothstep(0.16,0.38,gLen);
  let rockFactor=clamp(max(smoothstep(0.16,0.38,gFine),smoothstep(1.4,3.0,iribarren)*smoothstep(0.09,0.22,gFine)),0.0,1.0);
  let seawardExposure=clamp(rawTransmit*(0.25+0.75*onshoreAlign),0.0,1.0);
  let h=max(0.0,-bedSmooth);
  let breakDepth=clamp(1.4+1.42*hsTotal*seawardExposure,1.6,6.2);
  // Ocean-floor drag boosts 3D swell height during shoaling (Green's law) and collapses it inside the surf zone after breaking.
  let shoalBoost=1.0+0.52*seawardExposure*smoothstep(20.0,breakDepth,h)*smoothstep(0.45,breakDepth*0.72,h);
  let surfDiss=mix(0.22,1.0,smoothstep(0.08,min(breakDepth*0.75,2.4),h));
  let swellScale=clamp(rawTransmit*shoalBoost*surfDiss,0.0,1.55);
  let fetchFactor=smoothstep(25.0,620.0,fetchDist);
  let chopScale=mix(0.42+0.36*fetchFactor,1.0,rawTransmit)*(1.0-0.62*smoothstep(-1.2,0.25,bedNear));
  let refractWeight=(1.0-smoothstep(1.0,26.0,h))*smoothstep(0.0015,0.016,gLen)*beachFactor;
  var breakFoam=0.0;
  var dispOffset=vec3f(0.0);
  var extraSlope=vec2f(0.0);
  var curlPhase=0.0;
  var swashFlow=0.0;
  var rockImpact=0.0;
  var sediment=0.0;
  let relP=p;
  let k0=clamp(2.0*PI/swellLen,0.055,0.11);
  let omega=clamp(sqrt(9.81*k0)*1.65,1.35,2.05);
  let energyMask=clamp(hsTotal/0.62,0.0,1.0);
  // ---- A. Beach & shoal shoaling, sharp cresting, 3D plunging curl, foaming bore & backwash sediment ----
  if(bedSmooth>-22.0 && bedSmooth<1.35 && seawardExposure>0.05 && hsTotal>0.05 && beachFactor>0.02){
    // Snell's law refraction: ocean-floor drag delays phase in the shallows (+shoreDir), bending crests parallel to the shore.
    let hNorm=clamp(h/16.0,0.0,1.0);
    let dragLag=3.6*beachFactor*(1.0-sqrt(hNorm+0.032));
    let peelMod=gnoise(p*0.0055)*0.62+gnoise(p*0.019-shoreDir*F.camPos.w*0.06)*0.22;
    let psi=dot(relP,swellProp)*k0+dragLag-F.camPos.w*omega+peelMod;
    let kShoal=3.6*beachFactor*clamp(gLen,0.020,0.11)/(32.0*sqrt(hNorm+0.032));
    let kLocal=swellProp*k0+shoreDir*kShoal;
    let propDir=normalize(kLocal);
    // Shoaling & surf-zone 3D breaker envelope: steepens sharply over the sandbar and surges up the foreshore.
    let shoalIn=1.0-smoothstep(5.5,20.0,h);
    let boreSust=mix(0.26,1.0,smoothstep(0.08,breakDepth,h))*(1.0-smoothstep(0.04,0.88,bedNear));
    let groupEnv=0.76+0.24*sin(psi*0.27-F.camPos.w*0.21+gnoise(p*0.0035)*1.4);
    let waveAmp=clamp(0.64*hsTotal,0.0,1.45)*seawardExposure*beachFactor*shoalIn*boreSust*groupEnv;
    // Bottom-drag asymmetry + cnoidal sharpening: trough stalls while crest overtakes it and pitches forward.
    let shoalT=1.0-smoothstep(1.1,11.5,h);
    let skewAlpha=mix(0.24,0.88,shoalT);
    let cnoidalGamma=mix(0.12,0.44,shoalT);
    let sinPsi=sin(psi);
    let cosPsi=cos(psi);
    let theta=psi-skewAlpha*cosPsi;
    let dThetaDpsi=1.0+skewAlpha*sinPsi;
    let sinT=sin(theta);
    let cosT=cos(theta);
    let sin2T=2.0*sinT*cosT;
    let cos2T=cosT*cosT-sinT*sinT;
    let waveProfile=cosT+cnoidalGamma*(cos2T-0.28);
    let dWaveDpsi=-(sinT+2.0*cnoidalGamma*sin2T)*dThetaDpsi;
    var boreHeight=waveAmp*waveProfile;
    let pitchFactor=shoalT*(1.0-smoothstep(-0.04,0.72,bedNear));
    // Damp horizontal fold cleanly near ultra-shallow sandbars & channels so CDLOD triangles never fold over or stripe!
    let foldSafe=smoothstep(-0.28,-1.55,bed);
    var horizSurge=waveAmp*(0.70+0.60*pitchFactor)*(sin(theta+0.36)+0.28*cnoidalGamma*sin(2.0*theta+0.45))*foldSafe;
    // True 3D continuous plunging/curling overhang right on the 6.25 cm ocean mesh (zero disconnected blobs!):
    let plungeBand=smoothstep(breakDepth*1.52,breakDepth*0.74,h)*smoothstep(0.24,breakDepth*0.44,h)*(1.0-smoothstep(-0.08,0.40,bedNear));
    let crestArch=smoothstep(0.24,0.96,cos(theta-0.12));
    let lipTip=smoothstep(0.46,0.97,cos(theta-0.44))*smoothstep(-0.15,0.75,sinT+0.25);
    let curlStr=clamp(energyMask*seawardExposure*beachFactor*plungeBand*groupEnv,0.0,1.0);
    let curlForward=waveAmp*1.02*plungeBand*pow(crestArch,1.45)*foldSafe;
    let curlLift=waveAmp*0.46*plungeBand*pow(crestArch,1.65)*(1.0-0.50*lipTip);
    let curlHook=-waveAmp*0.24*plungeBand*lipTip;
    horizSurge+=curlForward;
    boreHeight+=curlLift+curlHook;
    // Asymmetric swash run-up (fast bore up-beach) vs backwash drainage (sustained draw-down seaward)
    let swashEnv=smoothstep(-3.6,-0.25,bedNear)*(1.0-smoothstep(0.15,1.05,bedNear));
    let boreSurge=smoothstep(0.10,0.90,cos(theta-0.30));
    let backDrain=smoothstep(0.08,0.84,-cos(theta+0.22));
    let swashLift=waveAmp*0.42*swashEnv*(boreSurge*0.85-backDrain*0.28);
    boreHeight+=swashLift;
    dispOffset+=vec3f(propDir.x*horizSurge,boreHeight,propDir.y*horizSurge);
    let curlWallSlope=curlStr*crestArch*1.28;
    extraSlope+=kLocal*(waveAmp*dWaveDpsi*1.45)-propDir*curlWallSlope;
    curlPhase=clamp(curlStr*max(crestArch*0.85,lipTip*1.15),0.0,1.0);
    swashFlow=clamp((boreSurge-backDrain*1.15)*swashEnv*seawardExposure*energyMask, -1.0, 1.0);
    // Distinct breaking wave crests: keep concave rising wall glassy, break whitewater tightly along the pitching lip!
    let frontFace=pow(max(0.0,cos(theta-0.46)),4.2);
    let breakBand=smoothstep(breakDepth+1.4,breakDepth*0.60,h)*smoothstep(0.10,0.52,h)*(1.0-smoothstep(0.02,0.50,bedNear));
    let crestBreak=frontFace*breakBand*(0.92+0.34*lipTip);
    // Delicate cellular foam lace briefly trailing a broken crest — keeps troughs dark, glossy, and transparent
    let rollerPhase=pow(max(0.0,cos(theta+0.24)),2.4);
    let innerSurf=smoothstep(breakDepth*0.92,0.22,h)*(1.0-smoothstep(0.02,0.54,bedNear));
    let rollerTex=smoothstep(0.16,0.78,gnoise(p*0.28-propDir*F.camPos.w*0.55)*0.65+gnoise(p*0.72+vec2f(3.7,-2.1))*0.35);
    let rollerWake=rollerPhase*innerSurf*rollerTex;
    let swashZone=smoothstep(-0.85,-0.02,bedNear)*(1.0-smoothstep(0.08,0.52,bedNear));
    let swashPulse=pow(max(0.0,cos(theta-0.24)),3.0);
    let swashEdge=swashZone*swashPulse*(0.35+0.65*rollerTex);
    breakFoam=clamp(energyMask*seawardExposure*beachFactor*groupEnv*(crestBreak*0.96+rollerWake*0.24+swashEdge*0.34),0.0,0.96);
    // Suspended sand/mud sediment churned in the breaker trough and dragged seaward by receding backwash!
    let sedZone=smoothstep(breakDepth*1.55,0.28,h)*(1.0-smoothstep(0.06,0.72,bedNear))*(1.0-rockFactor*0.85);
    let sedDrainBoost=0.55+0.95*backDrain+0.45*crestBreak;
    let sedSwirl=0.50+0.50*gnoise(p*0.14+swellProp*F.camPos.w*0.52+vec2f(gnoise(p*0.075)*2.0,0.0));
    sediment=clamp(energyMask*seawardExposure*beachFactor*sedZone*sedDrainBoost*(0.52+0.48*sedSwirl)*groupEnv,0.0,1.0);
  }
  // ---- B. Steep rocky cliff, boulder headland & seawall crashing waves (clapotis surge, boil & back-reflection) ----
  // IMPORTANT: Phase uses spatially constant swellProp + scalar depth h (NEVER dot(p, shoreDir)!) so
  // curving headlands kilometers from world origin stay 100% smooth with zero moire/spiky artifacts.
  if(bedSmooth>-26.0 && bed<3.2 && seawardExposure>0.05 && hsTotal>0.05 && rockFactor>0.04){
    // Directness against the rock wall: flat-on impacts pile high & boil vertically; oblique rock prows stay sleeker & part waves like a bow!
    let directHit=clamp(dot(swellProp,shoreDir),0.0,1.0);
    let rockAlign=clamp(0.14+0.86*directHit,0.14,1.0);
    let flatBoost=0.40+0.85*directHit*directHit;
    let rockFoot=smoothstep(-14.0,-0.4,bed)*(1.0-smoothstep(0.85,3.2,bed));
    let rockContact=smoothstep(-3.6,-0.08,bed)*(1.0-smoothstep(0.85,2.8,bed));
    let kR=clamp(k0*1.12,0.06,0.115);
    let omegaR=omega*1.05;
    let hRockNorm=clamp(h/12.0,0.0,1.0);
    let dragRock=2.4*(1.0-sqrt(hRockNorm+0.02));
    let rockPeel=gnoise(p*0.014)*0.85+gnoise(p*0.042)*0.28;
    let psiIn=dot(relP,swellProp)*kR+dragRock-F.camPos.w*omegaR+rockPeel;
    let psiRef=-dot(relP,swellProp)*kR*1.08-dragRock*1.35-F.camPos.w*omegaR*1.06+rockPeel*0.65;
    let rockEnv=0.72+0.28*sin(psiIn*0.29-F.camPos.w*0.24+gnoise(p*0.007)*1.4);
    let rockAmp=clamp(0.56*hsTotal,0.0,1.45)*seawardExposure*rockFactor*rockAlign*rockFoot*rockEnv;
    // Standing clapotis pile-up scaled by directness + real continuous ocean-mesh climb right up the cliff wall!
    let incCrest=pow(max(0.0,cos(psiIn)),2.2);
    let incWave=cos(psiIn)+0.22*cos(2.0*psiIn);
    let refWave=0.34*cos(psiRef)*smoothstep(-10.0,-0.5,bed)*flatBoost;
    let wallHeave=rockAmp*(incWave*0.56+refWave*0.34+incCrest*1.15*rockContact*flatBoost);
    let wallPush=rockAmp*(sin(psiIn)*0.34-0.20*sin(psiRef));
    dispOffset+=vec3f(shoreDir.x*wallPush,wallHeave,shoreDir.y*wallPush);
    extraSlope+=swellProp*(rockAmp*kR*(-sin(psiIn)*1.05+0.55*sin(psiRef)));
    // Crisp wave-pulsed lacy whitewater collar tightly anchored at the rock waterline (zero offshore snowfield!)
    let crashPulse=pow(max(0.0,cos(psiIn-0.14)),2.6);
    let rockLace=smoothstep(0.22,0.80,0.5+0.5*(gnoise(p*0.42-swellProp*F.camPos.w*0.55)*0.62+gnoise(p*1.12+vec2f(2.7,-4.3))*0.38));
    let crashBoil=clamp(energyMask*seawardExposure*rockFactor*rockAlign*rockEnv*rockContact*(0.04+1.15*crashPulse*flatBoost)*mix(0.45,1.0,rockLace),0.0,1.0);
    let rockCollar=clamp(energyMask*seawardExposure*rockFactor*rockAlign*rockContact*(crashPulse*0.92*flatBoost+0.12*rockLace)*rockLace,0.0,0.92);
    rockImpact=max(rockImpact,crashBoil);
    breakFoam=max(breakFoam,rockCollar);
    let rockDrain=smoothstep(0.10,0.86,-cos(psiIn+0.25))*rockContact*seawardExposure*energyMask*rockFactor;
    swashFlow=select(swashFlow,clamp(crashPulse*rockContact-rockDrain,-1.0,1.0),rockFactor>0.45);
    curlPhase=max(curlPhase,crashBoil*0.42);
  }
  let leeWeight=(1.0-rawTransmit)*(1.0-smoothstep(-0.85,0.25,bed))*mix(0.45,1.0,fetchFactor)*clamp(hsTotal/0.8,0.0,1.0);
  if(leeWeight>0.02){
    let leeDir1=normalize(vec2f(swellProp.x*0.48-swellProp.y*0.877,swellProp.x*0.877+swellProp.y*0.48));
    let leeDir2=normalize(vec2f(swellProp.x*0.76+swellProp.y*0.65,-swellProp.x*0.65+swellProp.y*0.76));
    let k1=0.28;
    let k2=0.52;
    let ph1=dot(relP,leeDir1)*k1-F.camPos.w*1.65+gnoise(p*0.018)*1.8;
    let ph2=dot(relP,leeDir2)*k2-F.camPos.w*2.15+gnoise(p*0.031+vec2f(7.3,2.9))*1.6;
    let env=0.62+0.38*gnoise(p*0.012-leeDir1*F.camPos.w*0.08);
    let amp1=0.095*leeWeight*env;
    let amp2=0.058*leeWeight*env;
    dispOffset.y+=amp1*sin(ph1)+amp2*sin(ph2);
    extraSlope+=leeDir1*(amp1*k1*cos(ph1))+leeDir2*(amp2*k2*cos(ph2));
  }
  return CoastalWaveState(swellScale,chopScale,breakFoam,dispOffset,extraSlope,shoreDir,refractWeight,bed,curlPhase,swashFlow,rockImpact,sediment,rockFactor);
}
fn coastalRefractDisp(d:vec3f,cws:CoastalWaveState)->vec3f{
  let rw=cws.refractWeight;
  if(rw<=0.001){return d;}
  let tangDir=vec2f(-cws.shoreDir.y,cws.shoreDir.x);
  let dCrossShore=dot(d.xz,cws.shoreDir);
  let dAlongShore=dot(d.xz,tangDir);
  let xzRef=cws.shoreDir*dCrossShore*(1.0+rw*0.28)+tangDir*dAlongShore*(1.0-rw*0.68);
  return vec3f(xzRef.x,d.y,xzRef.y);
}
fn coastalRefractSlope(p:vec2f,sl:vec2f,cws:CoastalWaveState)->vec2f{
  let rw=cws.refractWeight;
  let shelterDamp=mix(0.52,1.0,clamp(cws.swellScale+0.25,0.0,1.0));
  if(rw<=0.001){return sl*shelterDamp;}
  let tangDir=vec2f(-cws.shoreDir.y,cws.shoreDir.x);
  let slCrossShore=dot(sl,cws.shoreDir);
  let slAlongShore=dot(sl,tangDir);
  let refracted=cws.shoreDir*slCrossShore*(1.0+rw*0.35)+tangDir*slAlongShore*(1.0-rw*0.72);
  return refracted*shelterDamp;
}
fn coastalBreakerFoam(p:vec2f,height:f32,sl:vec2f,cws:CoastalWaveState)->f32{
  let bed=cws.bed;
  if(bed<=-18.0 || bed>=1.2){return cws.breakFoam;}
  let h=max(0.12,-bed);
  let frontSlope=max(0.0,-dot(sl,cws.shoreDir));
  let dragRatio=max(0.0,height+0.04)/max(h,0.52);
  let expGate=smoothstep(0.26,0.72,cws.swellScale);
  let depthBreak=smoothstep(0.32,0.72,dragRatio)*smoothstep(0.18,0.44,frontSlope)*smoothstep(-12.0,-0.45,bed)*(1.0-smoothstep(0.02,0.58,bed))*expGate;
  let curlLip=cws.curlPhase*smoothstep(0.16,0.68,frontSlope+cws.curlPhase*0.42)*0.94;
  let rockBoil=cws.rockImpact*0.72;
  return clamp(max(max(cws.breakFoam,max(curlLip,rockBoil)),depthBreak),0.0,1.0);
}
`;
export const COASTAL_WATER = COASTAL_WAVE_CORE + /* wgsl */ `
// The colour coming up through the water. Reflections, sun glitter and foam lie on top of it, so the
// waves stay visible right up to the beach. Deep water (height never approaches -58 m) is left as it is.
fn coastalBody(body:vec3f,bed:f32)->vec3f{
  if(bed<=-58.0){return body;}
  // Deep blue gives way with depth. Over clear tropical sand it runs through turquoise to pale
  // aqua at 2-8 m, while fading out in ultra-shallow edges (< 1.5 m) so waterTransmission refracts
  // the real submerged golden sand without an artificial neon-cyan moat ring around sandbars!
  // On cold CDOM-rich northern coasts (Gulf of Maine, Bay of Fundy, North Atlantic) and estuaries,
  // humic tannins + phytoplankton shift nearshore body scatter into dark cold spruce-emerald / olive-slate.
  let clarity=coastalWindowU.bounds.w;
  let light=(sunIlluminance()*max(F.sunDir.y,0.0)+lunarIlluminance()*max(lunarDirection().y,0.0))/PI+skyAtmo(vec3f(0,1,0));
  let shallowFade=smoothstep(-0.18,-2.2,bed);
  let shelf=smoothstep(-32.0,-6.5,bed)*smoothstep(-0.15,-1.5,bed);
  let sand=smoothstep(-9.5,-1.4,bed)*shallowFade;
  var col=mix(body,vec3f(0.014,0.155,0.205)*light,shelf*0.84*clarity);
  col=mix(col,vec3f(0.068,0.275,0.260)*light,sand*0.52*clarity);
  let coldShelf=smoothstep(-42.0,-3.5,bed);
  let coldCove=smoothstep(-14.0,-0.40,bed)*smoothstep(-0.08,-1.1,bed);
  let bgRatio=F.waterCol.b/max(F.waterCol.g,1e-4);
  let murkyT=1.0-smoothstep(1.15,1.85,bgRatio);
  let coldDeepCol=mix(vec3f(0.0048,0.0165,0.0155),vec3f(0.0095,0.0175,0.0115),murkyT)*light;
  let coldShallowCol=mix(vec3f(0.0085,0.0225,0.0150),vec3f(0.0210,0.0255,0.0135),murkyT)*light;
  col=mix(col,coldDeepCol,coldShelf*0.64*(1.0-clarity));
  return mix(col,coldShallowCol,coldCove*0.54*(1.0-clarity));
}
// Enriched surf-zone optical body: backlit translucent emerald-jade curling barrels, rock-crash micro-bubble
// plumes, and substrate-aware suspended sand/mud sediment swirls dragged seaward by backwash drainage!
fn coastalBodySurf(body:vec3f,p:vec2f,cws:CoastalWaveState,sweVel:vec2f)->vec3f{
  var col=coastalBody(body,cws.bed);
  if(cws.bed<=-32.0){return col;}
  let clarity=coastalWindowU.bounds.w;
  let light=(sunIlluminance()*max(F.sunDir.y,0.0)+lunarIlluminance()*max(lunarDirection().y,0.0))/PI+skyAtmo(vec3f(0,1,0));
  let t=F.camPos.w;
  // 1. Subtle natural backlit emerald-jade glow inside thin curling wave faces (bottle-green on cold coasts, aqua in tropics)
  if(cws.curlPhase>0.02){
    let emerald=mix(F.waterCol.rgb*1.35,mix(vec3f(0.012,0.052,0.036),vec3f(0.036,0.205,0.190),clarity),0.65)*light;
    col=mix(col,emerald,clamp(cws.curlPhase*0.42,0.0,0.46));
  }
  // 2. Subtle aerated seawater tint strictly at the active rock impact collar
  if(cws.rockImpact>0.02){
    let bubbleTint=mix(F.waterCol.rgb*1.45,mix(vec3f(0.024,0.056,0.052),vec3f(0.095,0.220,0.240),clarity),0.55)*light;
    col=mix(col,bubbleTint,clamp(cws.rockImpact*0.36,0.0,0.40));
  }
  // 3. Suspended sand / mud / silt plumes dragged seaward by backwash & churning in the surf trough
  let backVel=max(0.0,-dot(sweVel,cws.shoreDir));
  let sedAmt=clamp(cws.sediment*(1.15+min(backVel,2.5)*0.48),0.0,1.0);
  if(sedAmt>0.015){
    // Advect swirling turbulent sediment clouds seaward along (-shoreDir + live SWE backwash velocity)
    let flowAdv=(-cws.shoreDir*1.05+sweVel*0.45);
    let q=p-flowAdv*(t*0.85);
    let warp=vec2f(gnoise(q*0.14+vec2f(3.1,7.4)),gnoise(q*0.14+vec2f(-5.2,2.8)))*2.8;
    let billow=0.50+0.50*gnoise((q+warp)*0.24);
    let fineSilt=0.50+0.50*gnoise((q+warp*0.55)*0.72-flowAdv*(t*0.42));
    let plume=clamp(sedAmt*(0.52+0.48*smoothstep(0.12,0.82,billow*0.64+fineSilt*0.36)),0.0,0.94);
    // Rich wet golden-ochre sand plumes dragged seaward on beaches vs earthy umber-silt mud plumes on estuary coasts
    let sandCloud=vec3f(0.46,0.34,0.17)*light;
    let mudCloud=vec3f(0.21,0.145,0.080)*light;
    let sedCol=mix(mudCloud,sandCloud,smoothstep(0.25,0.82,clarity))*(0.74+0.42*fineSilt);
    col=mix(col,sedCol,plume*0.92);
  }
  return col;
}
fn coastalSwash(color:vec3f,p:vec2f,bed:f32,height:f32,foamLight:vec3f)->vec3f{
  if(bed<=-58.0){return color;}
  let depth=height-bed;
  let t=F.camPos.w;
  // Subtle broken bubbly hairline strictly when surface waves actually surge above mean water (zero static sandbar rings!)
  let lace=smoothstep(0.24,0.82,0.5+0.5*gnoise(p*0.72+vec2f(t*0.14,-t*0.10)))*smoothstep(0.20,0.80,0.5+0.5*gnoise(p*2.1-vec2f(t*0.20,t*0.12)));
  let edgeRim=(1.0-smoothstep(0.01,0.15,abs(depth)))*smoothstep(0.06,0.38,height)*lace;
  return mix(color,foamLight,clamp(edgeRim*0.28,0.0,0.28));
}
// Directional swash bore + seaward-draining backwash lacy foam filaments + rocky boil rim.
// Strictly gated by real wave activity so calm coves, sheltered harbors, and leeward sandbars stay ring-free!
fn coastalSwashRich(color:vec3f,p:vec2f,cws:CoastalWaveState,height:f32,foamLight:vec3f,sweVel:vec2f)->vec3f{
  if(cws.bed<=-58.0){return color;}
  let waveAct=smoothstep(0.14,0.52,max(max(cws.breakFoam,cws.rockImpact),abs(cws.swashFlow)));
  if(waveAct<=0.005){return color;}
  let depth=height-cws.bed;
  let t=F.camPos.w;
  let windP=normalize(F.windP[0].xy+vec2f(1e-5,0.0));
  let swP=select(windP,vec2f(cos(F.windP[0].w),sin(F.windP[0].w)),abs(F.windP[0].w)>0.1);
  let swT=vec2f(-swP.y,swP.x);
  // Spatially constant basis (swP, swT) avoids any distant-origin moire!
  let crossC=dot(p,swP);
  let alongC=dot(p,swT);
  let backMag=clamp(-cws.swashFlow+max(0.0,-dot(sweVel,cws.shoreDir))*0.45,0.0,1.2);
  let runupMag=clamp(cws.swashFlow+max(0.0,dot(sweVel,cws.shoreDir))*0.35,0.0,1.2);
  let shallowBand=(1.0-smoothstep(0.02,0.42,abs(depth)))*smoothstep(-1.6,0.04,cws.bed);
  // Narrow, broken, rhythmic leading bore foam lip pushing up an exposed beach face
  let boreTex=smoothstep(0.22,0.82,0.5+0.5*gnoise(vec2f(alongC*0.72,crossC*1.05-t*1.45)));
  let boreRim=shallowBand*smoothstep(0.32,0.84,runupMag)*(1.0-smoothstep(0.03,0.26,depth))*boreTex*waveAct;
  // Open lacy spiderweb foam veins draining seaward down-slope, leaving wide windows to see dragged sand/mud underneath!
  let warpD=gnoise(p*0.24)*1.4;
  let drainUV=vec2f(alongC*0.95+warpD,crossC*0.32+t*1.25);
  let drainStreaks=smoothstep(0.32,0.82,gnoise(drainUV)+0.42*gnoise(drainUV*2.3+vec2f(4.7,-1.9)));
  let drainBand=smoothstep(-1.8,-0.02,cws.bed)*(1.0-smoothstep(0.04,0.52,cws.bed))*smoothstep(0.16,0.68,backMag)*waveAct;
  let drainWeb=drainBand*drainStreaks*0.36;
  // Sandy/muddy foam tinting in turbid beach backwash (foam picks up golden-silt warmth at the wet rim)
  let clarity=coastalWindowU.bounds.w;
  let siltFoamTint=mix(vec3f(0.80,0.73,0.62),vec3f(0.93,0.88,0.78),clarity);
  let tintedFoam=mix(foamLight,foamLight*siltFoamTint,clamp(cws.sediment*0.58,0.0,0.58));
  let rockRim=cws.rockImpact*(1.0-smoothstep(0.06,1.05,max(depth,0.0)))*smoothstep(0.16,0.80,0.5+0.5*gnoise(p*0.65-swP*t*0.9));
  let extraFoam=clamp(max(max(boreRim*0.56,drainWeb),rockRim*0.68),0.0,0.78);
  return mix(color,tintedFoam,extraFoam);
}
`;
// Coastal wave physics (coastalWaveState, coastalRefractDisp, coastalRefractSlope) for GPU compute passes
// (buoyancy probes & trade vessel wave hydro) without rendering-only sky/atmosphere dependencies.
export function coastalWaterComputeWGSL(group = 1) {
  return NOISE_WGSL + TIDE_STATE_STUB + '\nconst PI: f32 = 3.14159265358979;\n' + (group === 2 ? COASTAL_WAVE_CORE : COASTAL_WAVE_CORE.replaceAll('@group(2)', `@group(${group})`));
}

export const TERRAIN_LIGHT = FRAME_WGSL + ATMO_CORE_WGSL + /* wgsl */ `
@group(0) @binding(0) var<uniform> F:Frame;
@group(0) @binding(1) var transLUT:texture_2d<f32>;
@group(0) @binding(2) var skyLUT:texture_2d<f32>;
@group(0) @binding(3) var sampC:sampler;
@group(0) @binding(4) var elevation:texture_2d<f32>;
@group(0) @binding(5) var lightOut:texture_storage_2d<rgba16float,write>;
@group(0) @binding(6) var<uniform> LAND:Land;
@group(0) @binding(7) var<uniform> nearTerrain:NearLand;
@group(0) @binding(8) var<storage,read> nearElevation:array<f32>;
` + LAND_SAMPLING + SKY_RENDER_FUNCS + /* wgsl */ `
fn skyBodyVisibility(p:vec2f,h:f32,dir:vec3f)->f32{
  // Pure mountain & coastal-cliff terrain-on-terrain horizon shadow; live 2D cloud shadows are sampled per-fragment.
  var v=1.0;
  let horizontal=max(length(dir.xz),0.01);let direction=dir.xz/horizontal;
  for(var i=0u;i<20u;i++){
    let reach=8.0*pow(1.24,f32(i));
    let rayHeight=h+1.6+reach*dir.y/horizontal;
    v*=smoothstep(-1.8,5.5,rayHeight-landHeight(p+direction*reach));
  }
  return v;
}
fn skyApertureVisibility(p:vec2f,h:f32)->f32{
  // 8-azimuth horizon-angle cosine-weighted sky visibility baked into landLight.a for deep ravine & cliff-base AO.
  var openSum=0.0;
  for(var a=0u;a<8u;a++){
    let ang=f32(a)*0.78539816;
    let dir=vec2f(cos(ang),sin(ang));
    var maxSlope=0.0;
    maxSlope=max(maxSlope,(landHeight(p+dir*22.0)-h)/22.0);
    maxSlope=max(maxSlope,(landHeight(p+dir*65.0)-h)/65.0);
    maxSlope=max(maxSlope,(landHeight(p+dir*180.0)-h)/180.0);
    openSum+=1.0/(1.0+maxSlope*maxSlope);
  }
  return clamp(openSum*0.125,0.30,1.0);
}
@compute @workgroup_size(8,8)
fn main(@builtin(global_invocation_id) id:vec3u){
  let size=textureDimensions(lightOut);if(any(id.xy>=size)){return;}
  let p=(vec2f(id.xy)+0.5)/vec2f(size)*LAND.domain.z-LAND.domain.z*0.5+LAND.domain.xy;
  let h=landHeight(p);
  var visibility=0.0;if(F.sunDir.y>0.0){visibility=skyBodyVisibility(p,h,F.sunDir.xyz);}
  var moonVisibility=0.0;if(lunarIrradiance()>0.0){moonVisibility=skyBodyVisibility(p,h,lunarDirection());}
  // 3-scale valley/ridge cavity AO stored in .b for ravine darkening, ridge highlights & inland valley mist pooling.
  let hAvg0=0.25*(landHeight(p+vec2f(18.0,0.0))+landHeight(p-vec2f(18.0,0.0))+landHeight(p+vec2f(0.0,18.0))+landHeight(p-vec2f(0.0,18.0)));
  let hAvg1=0.25*(landHeight(p+vec2f(52.0,0.0))+landHeight(p-vec2f(52.0,0.0))+landHeight(p+vec2f(0.0,52.0))+landHeight(p-vec2f(0.0,52.0)));
  let hAvg2=0.25*(landHeight(p+vec2f(140.0,0.0))+landHeight(p-vec2f(140.0,0.0))+landHeight(p+vec2f(0.0,140.0))+landHeight(p-vec2f(0.0,140.0)));
  let cavity=clamp((h-hAvg0)*0.075+(h-hAvg1)*0.048+(h-hAvg2)*0.022,-0.55,0.40);
  let skyVis=skyApertureVisibility(p,h);
  textureStore(lightOut,vec2i(id.xy),vec4f(visibility,moonVisibility,cavity,skyVis));
}
`;

// Shared lighting, atmosphere, cloud and land-shadow finish used by land, city and forest continuum pipelines
// without forcing forest shaders to compile unused terrain/building/Neural-PBR code.
export const TERRAIN_FINISH_ONLY = FRAME_WGSL + ATMO_CORE_WGSL + SHADOW_FRAME + CONTINUUM_CORE_WGSL + RAIN_SURFACE_WGSL + /* wgsl */ `
@group(0) @binding(0) var<uniform> F:Frame;
@group(0) @binding(1) var transLUT:texture_2d<f32>;
@group(0) @binding(2) var skyLUT:texture_2d<f32>;
@group(0) @binding(3) var sampC:sampler;
@group(0) @binding(4) var envCube:texture_cube<f32>;
@group(0) @binding(5) var landLight:texture_2d<f32>;
@group(0) @binding(6) var<uniform> LAND:Land;
struct Land {domain:vec4f};
@group(0) @binding(19) var<uniform> landSH:ShadowFrame;
@group(0) @binding(20) var landSolidShadow:texture_depth_2d;
@group(0) @binding(21) var landShadowCompare:sampler_comparison;
@group(0) @binding(25) var<uniform> landNearSH:ShadowFrame;
@group(0) @binding(26) var landNearShadow:texture_depth_2d;
` + LAND_CLOTH_SHADOW + SKY_RENDER_FUNCS + CLOUD_SHADOW_BINDINGS + /* wgsl */ `
// How far inside the shadow map a place lies: 0 at its edge and beyond, 1 well within. Reads no texture.
fn landShadowCover(p:vec4f)->f32{
  let uv=p.xy*vec2f(0.5,-0.5)+0.5;
  let edge=min(min(uv.x,1.0-uv.x),min(uv.y,1.0-uv.y));
  return smoothstep(0.0,0.06,edge)*step(0.0,p.z)*step(p.z,1.0);
}
fn landNearCover(p:vec4f)->f32{
  let uv=p.xy*vec2f(0.5,-0.5)+0.5;
  let edge=min(min(uv.x,1.0-uv.x),min(uv.y,1.0-uv.y));
  return smoothstep(0.0,0.12,edge)*step(0.0,p.z)*step(p.z,1.0);
}
fn landShadowCoverage(world:vec3f)->f32{
  if(landSH.origin.w<0.5){return 0.0;}
  return landShadowCover(landSH.lightView*vec4f(world-landSH.origin.xyz,1.0));
}
// High-resolution near cascade (~4.9 cm/texel solid + ~7.6 cm/texel C1 B-spline cloth) with 4-tap PCSS blocker
// search and contact-hardening 9-tap PCF penumbra, seamlessly blending into the far cascade across its outer 12% margin.
fn landNearShadowSample(world:vec3f,normal:vec3f,nl:f32,facing:f32,sinA:f32)->vec4f{
  if(landNearSH.origin.w<0.5){return vec4f(1.0,1.0,1.0,0.0);}
  let nTex=max(landNearSH.texel.x,0.025);
  let nOffset=normal*facing*(nTex*0.35+nTex*0.45*sinA)+landNearSH.sun.xyz*(nTex*0.28);
  let pN=landNearSH.lightView*vec4f(world-landNearSH.origin.xyz+nOffset,1.0);
  let nearFade=landNearCover(pN);
  if(nearFade<=0.001){return vec4f(1.0,1.0,1.0,0.0);}
  let uvN=pN.xy*vec2f(0.5,-0.5)+0.5;
  let refN=min(pN.z-max(0.028,nTex*0.72)/max(landNearSH.sun.w,1.0),0.99999);
  let dimN=vec2i(textureDimensions(landNearShadow));
  let fDimN=max(vec2f(dimN),vec2f(1.0));
  // 4-tap PCSS blocker search in near cascade for realistic contact-hardening shadows (sharp near boots/eaves, soft far).
  let baseCell=vec2i(floor(uvN*fDimN-0.5));
  var blockerSum=0.0;var blockerW=0.0;
  for(var bi=0;bi<4;bi++){
    let stepC=vec2i(select(-1,1,(bi&1)==1),select(-1,1,(bi>>1)==1))*2;
    let at=clamp(baseCell+stepC,vec2i(0),dimN-vec2i(1));
    let dB=textureLoad(landNearShadow,at,0);
    let wB=smoothstep(0.00001,0.00025,refN-dB);
    blockerSum+=dB*wB;blockerW+=wB;
  }
  let blocker=select(refN,blockerSum/max(blockerW,1e-5),blockerW>1e-4);
  let penumbraM=max(refN-blocker,0.0)*landNearSH.sun.w*0.016;
  let penTex=clamp(penumbraM/max(nTex,0.02),0.55,2.6);
  let stepN=penTex/fDimN;
  var nSum=0.0;
  let kW=array<f32,3>(0.25,0.5,0.25);
  for(var ky=0;ky<3;ky++){
    let oy=f32(ky-1)*stepN.y;
    for(var kx=0;kx<3;kx++){
      let ox=f32(kx-1)*stepN.x;
      nSum+=textureSampleCompareLevel(landNearShadow,landShadowCompare,uvN+vec2f(ox,oy),refN)*(kW[kx]*kW[ky]);
    }
  }
  let nearCloth=landNearClothShadow(uvN,refN);
  return vec4f(nSum*nearCloth,nearFade);
}
// The light is the sun by day and the moon once it takes over (F.celestial.w), and the map is drawn from
// whichever it is. Callers pass the result through solarShadowVisibility and lunarShadowVisibility. What
// canvas stands between colours it (LAND_CLOTH_SHADOW).
fn landShadowVisibility(world:vec3f,normal:vec3f)->vec3f{
  if(landSH.origin.w<0.5){return vec3f(1.0);}
  let nl=dot(normal,landSH.sun.xyz);
  let facing=select(-1.0,1.0,nl>=0.0);
  let tex=max(landSH.texel.x,0.08);
  let sinA=sqrt(max(1.0-nl*nl,0.0));
  let offset=normal*facing*(tex*0.36+tex*0.54*sinA)+landSH.sun.xyz*(tex*0.28);
  let p=landSH.lightView*vec4f(world-landSH.origin.xyz+offset,1.0);
  let uv=p.xy*vec2f(0.5,-0.5)+0.5;
  let fade=landShadowCover(p);
  if(fade<=0.0){return vec3f(1.0);}
  let nearRes=landNearShadowSample(world,normal,nl,facing,sinA);
  if(nearRes.w>=0.999){
    return mix(vec3f(1.0),nearRes.rgb,fade);
  }
  // Scale depth bias with shadow-map world texel size so coarse land boxes stay acne-free.
  let refZ=min(p.z-max(0.09,tex*0.88)/max(landSH.sun.w,1.0),0.99999);
  let cloth=landClothShadow(uv,refZ);
  let dim=vec2f(textureDimensions(landSolidShadow));
  let texel=0.65/max(dim,vec2f(1.0));
  var sum=0.0;
  sum+=textureSampleCompareLevel(landSolidShadow,landShadowCompare,uv+vec2f(-texel.x,-texel.y),refZ)*0.25;
  sum+=textureSampleCompareLevel(landSolidShadow,landShadowCompare,uv+vec2f(texel.x,-texel.y),refZ)*0.25;
  sum+=textureSampleCompareLevel(landSolidShadow,landShadowCompare,uv+vec2f(-texel.x,texel.y),refZ)*0.25;
  sum+=textureSampleCompareLevel(landSolidShadow,landShadowCompare,uv+vec2f(texel.x,texel.y),refZ)*0.25;
  let farVis=sum*cloth;
  return mix(vec3f(1.0),mix(farVis,nearRes.rgb,nearRes.w),fade);
}
struct LandVertex {
  @builtin(position) pos:vec4f,
  @location(0) world:vec3f,
  @location(1) normal:vec3f,
  @location(2) kind:vec2f,
  @location(3) leafUV:vec2f,
};
// What a crater does to ground it lies on. Plain ground has no cover to mix, so it never reads the rest.
struct LandPit{normal:vec3f,cover:f32,soil:vec3f,relief:f32,sun:f32,sky:f32,pool:f32,damp:f32,sand:f32};
// The opaque call graph contains neither discard nor a leaf texture fetch.
// Keep that property for Apple's hidden-surface removal; a runtime branch in
// one shared cutout fragment would still make solid ground a feedback shader.
// How much a surface's normal turns within one pixel. A mirror finish cannot show that detail, only
// strobe on whichever facet happens to catch the sun, so that spread widens the highlight instead
// (Kaplanyan and Tokuyoshi's geometric specular antialiasing). Set where a normal has its relief.
var<private> landNormalSpread:f32=0.0;
var<private> landWindowEmission:vec3f=vec3f(0.0);
var<private> landWetSSR:vec4f=vec4f(0.0);
// Realistic nocturnal household candle schedule shared across all city & port buildings:
//   - Only a sparse minority of windows light up at dusk (~26%), never whole facades at once
//   - Households progressively snuff candles as evening deepens into night (~26% -> ~4% at midnight)
//   - Early risers / bakers relight a modest scattering (~14%) shortly before dawn, then snuff at sunrise
//   - Per-window seed staggers turn-on and bedtime smoothly with zero hard pops when scrubbing time.
fn landNightWindowFactor(sunDir:vec3f,winSeed:f32)->f32{
  let darkEnv=1.0-smoothstep(-0.02,0.09,sunDir.y);
  if(darkEnv<=0.001){return 0.0;}
  // sunDir.x < 0 is west (evening/dusk), sunDir.x > 0 is east (pre-dawn); smooth blend across solar midnight.
  let isDawn=smoothstep(-0.18,0.18,sunDir.x);
  let eveDepth=smoothstep(-0.03,-0.46,sunDir.y);
  let eveFrac=mix(0.27,0.04,eveDepth);
  let dawnDepth=smoothstep(-0.02,-0.32,sunDir.y);
  let dawnFrac=mix(0.15,0.04,dawnDepth);
  let activeFrac=mix(eveFrac,dawnFrac,isDawn);
  let lit=1.0-smoothstep(activeFrac-0.025,activeFrac+0.015,winSeed);
  return darkEnv*lit;
}
fn landFinishShadowed(world:vec3f,n:vec3f,albedo:vec3f,diffuse:f32,ambientVisibility:f32,wet:f32,roughness:f32,shadowVis:vec3f)->vec4f{
  let uv=(world.xz-LAND.domain.xy)/LAND.domain.z+0.5;
  let edgeDist=min(min(uv.x,1.0-uv.x),min(uv.y,1.0-uv.y));
  let isPrimary=select(0.0,1.0,LAND.domain.w>0.05);
  let inPrimaryDomain=isPrimary*smoothstep(0.0,0.08,edgeDist);
  let bakedLight=textureSampleLevel(landLight,sampC,clamp(uv,vec2f(0.0),vec2f(1.0)),0.0);
  // Crisp real-time 2D cloud shadows everywhere paired with baked mountain horizon occlusion.
  let cloudSun=solarShadowVisibility(vec3f(cloudShadowAt(world*0.001,F.sunDir.xyz))).x;
  let sunlight=mix(1.0,bakedLight.r,inPrimaryDomain)*cloudSun;
  let valleyAO=clamp(1.0+bakedLight.b*inPrimaryDomain*0.52,0.66,1.15);
  let skyHorizonAO=mix(1.0,clamp(bakedLight.a,0.30,1.0),inPrimaryDomain);
  let effAmbVis=ambientVisibility*valleyAO*skyHorizonAO;
  // By day the map shades the sun; once the moon is the light it shades the moon and the sun is down.
  let direct=sunIlluminance()*sunlight*solarShadowVisibility(shadowVis);
  // Directional sky-hemisphere + ground/sea bounce irradiance from envCube
  let skyDir=normalize(vec3f(n.x*0.65,max(n.y,0.12),n.z*0.65));
  let skyIrr=textureSampleLevel(envCube,sampC,skyDir,6.0).rgb;
  let bounceDir=normalize(vec3f(n.x*0.5,-0.55,n.z*0.5));
  let groundIrr=textureSampleLevel(envCube,sampC,bounceDir,6.5).rgb*vec3f(0.84,0.83,0.78);
  let hemiMix=clamp(n.y*0.5+0.5,0.0,1.0);
  let ambient=mix(groundIrr*0.54,skyIrr,hemiMix);
  // Architectural cavity & eave self-shadowing + warm solar ground-bounce GI
  let archShadow=smoothstep(0.14,0.58,effAmbVis);
  let sunGroundBounce=direct*max(F.sunDir.y,0.0)*(1.0-max(n.y,0.0))*0.068*vec3f(0.84,0.74,0.58)*effAmbVis;
  let diffuseTerm=direct*diffuse*(0.30+0.70*archShadow)/PI+ambient*effAmbVis+sunGroundBounce;
  let isMetal=wet<-0.01;
  let effWet=select(wet,0.0,isMetal);
  // A metal reflects in its own colour (gold leaf gold, iron grey): its albedo's hue at full strength.
  let metalTint=select(vec3f(1.0),albedo/max(max(albedo.r,max(albedo.g,albedo.b)),1e-3),isMetal);
  // Porous wet darkening is already applied by rainWetSurface / shoreline / quay materials; never double-darken here.
  var col=albedo*diffuseTerm;
  // Physical GGX microfacet specular + roughness-mipmapped envCube reflections
  let v=normalize(F.camPos.xyz-world);
  let hRaw=v+F.sunDir.xyz;
  let h=select(vec3f(0.0,1.0,0.0),normalize(hRaw),length(hRaw)>1e-5);
  let nDotV=clamp(dot(n,v),1e-4,1.0);
  let nDotL=max(dot(n,F.sunDir.xyz),0.0);
  let nDotH=max(dot(n,h),0.0);
  let vDotH=clamp(dot(v,h),0.0,1.0);
  let effRough=clamp(roughness,0.035,0.98);
  let smoothFilm=select(clamp((0.52-effRough)/0.44,0.0,1.0)*effWet,1.0,isMetal);
  // Water has IOR 1.333 -> f0 ~ 0.020 at normal incidence (never boosted to silver-chrome 0.058).
  let f0=select(mix(0.038,0.020,effWet),clamp(-wet,0.18,0.56),isMetal);
  let maxF=select(mix(f0,0.72,smoothFilm),max(1.0-effRough*0.55,f0),isMetal);
  let fresnel=f0+(maxF-f0)*pow(clamp(1.0-nDotV,0.0,1.0),5.0);
  let fresnelSun=f0+(maxF-f0)*pow(clamp(1.0-vDotH,0.0,1.0),5.0);
  let a=effRough*effRough;
  let a2=clamp(a*a+landNormalSpread,1e-4,1.0);
  let denom=nDotH*nDotH*(a2-1.0)+1.0;
  let D=a2/(PI*denom*denom);
  let k=(effRough+1.0)*(effRough+1.0)*0.125;
  let G=(nDotV/(nDotV*(1.0-k)+k))*(nDotL/(nDotL*(1.0-k)+k));
  let specBRDF=(D*G*fresnelSun)/max(4.0*nDotV,1e-3);
  let dielectricIBL=mix(0.26*(1.0-smoothstep(0.38,0.84,effRough)),1.0,smoothFilm);
  let reflStrength=fresnel*dielectricIBL*(1.0-effRough*0.72)*(0.22+0.78*effAmbVis);
  var skyRefl=vec3f(0.0);
  if(reflStrength>0.001){
    var reflDir=reflect(-v,n);
    reflDir.y=max(reflDir.y,-0.12);
    let envMip=clamp(effRough*7.0,0.4,7.0);
    let envRefl=textureSampleLevel(envCube,sampC,normalize(reflDir),envMip).rgb;
    skyRefl=mix(envRefl,landWetSSR.rgb,clamp(landWetSSR.a,0.0,1.0))*reflStrength;
  }
  let specMask=select(clamp((0.72-effRough)/0.42,0.0,1.0)*(0.08+0.92*effWet),0.65,isMetal);
  col+=(direct*min(specBRDF,1.5)*specMask*(0.25+0.75*archShadow)+skyRefl)*metalTint;
  let cloudMoon=lunarShadowVisibility(vec3f(cloudShadowAt(world*0.001,lunarDirection()))).x;
  col+=lunarSurface(n,v,albedo,effRough,vec3f(f0)*metalTint,vec3f(mix(1.0,bakedLight.g,inPrimaryDomain)*cloudMoon)*lunarShadowVisibility(shadowVis));
  col+=lightningSurface(n,v,albedo,effRough)+worldFireSurface(world,n,v,albedo,effRough)+landWindowEmission;
  let valleyConcavity=clamp(-bakedLight.b*inPrimaryDomain*1.85,0.0,1.0);
  col=surfaceAirValleys(col,world,valleyConcavity);
  // Clip cloud integration at high mountain surfaces: high peaks entering the cloud deck get veiled
  // directly from the 2D cloud shadow/optical-depth map (zero 3D texture reads).
  let cloudBaseM=CF.shape.x*1000.0;
  let mountainVeil=smoothstep(max(320.0,cloudBaseM-260.0),max(580.0,cloudBaseM+320.0),world.y)*step(0.5,CF.screen.w);
  if(mountainVeil>0.001){
    let mSh=textureSampleLevel(cloudShadowMap,cloudShadowSampler,(world.xz*0.001+CF.advection.xy)/16.0+0.5,0.0).rg;
    let veilAlpha=clamp(1.0-mSh.r,0.0,0.82)*mountainVeil;
    let veilCol=textureSampleLevel(envCube,sampC,vec3f(0.0,1.0,0.0),6.5).rgb*0.55+sunIlluminance()*0.20*mSh.r;
    return vec4f(mix(col,veilCol,veilAlpha),1.0);
  }
  return vec4f(col,1.0);
}
fn landFinish(world:vec3f,n:vec3f,albedo:vec3f,diffuse:f32,ambientVisibility:f32,wet:f32,roughness:f32)->vec4f{
  return landFinishShadowed(world,n,albedo,diffuse,ambientVisibility,wet,roughness,landShadowVisibility(world,n));
}
`;

// Hardware 2D-array texture path for TERRAIN_CITY: replaces 12-20 uncached storage reads per building pixel
// with 1-2 hardware trilinear+anisotropic fetches (city uses only 9 sampled textures out of WebGPU's 16 ceiling).
const ARCH_MATERIAL_TEX_SAMPLERS = /* wgsl */ `
@group(0) @binding(17) var archMaterialSampler:sampler;
@group(0) @binding(18) var archMaterialTex:texture_2d_array<f32>;
fn sampleArchLayerGrad(layer:i32,uv:vec2f,ddx:vec2f,ddy:vec2f)->vec4f{
  return textureSampleGrad(archMaterialTex,archMaterialSampler,uv,max(layer,0),ddx,ddy);
}
fn sampleArchNormalMip(layer:i32,uv:vec2f,ddx:vec2f,ddy:vec2f)->vec4f{
  return textureSampleGrad(archMaterialTex,archMaterialSampler,uv,max(layer,0),ddx,ddy);
}
`;

const ARCH_MATERIAL_PBR_FN = /* wgsl */ `
struct ArchUVFrame{uv:vec2f,ddx:vec2f,ddy:vec2f,tanU:vec3f,tanV:vec3f,isSlopedRoof:bool,isTop:bool,isWallX:bool,turned:bool,cY:f32,sY:f32};
struct ArchPBR{albedo:vec3f,normalOffset:vec3f,roughness:f32,ao:f32,uv:vec2f,ddx:vec2f,ddy:vec2f,tanU:vec3f,tanV:vec3f};
fn archMaterialFrame(matIdx:i32,world:vec3f,n:vec3f,dx:vec3f,dy:vec3f,scale:vec2f,instYaw:f32,grain:f32)->ArchUVFrame{
  let relP=world-vec3f(LAND.domain.x,0.0,LAND.domain.y);
  let horizN=length(n.xz);
  // Sloped roofs (terracotta barrel tiles matIdx==3 & palm thatch matIdx==5):
  // Project UVs directly onto the roof slope's horizontal eave tangent (tileTan) and down-slope fall-line (slopeT)
  // so barrel tile flutes and thatch courses run straight down every roof slope from ridge to eave.
  let tileTan=select(vec3f(1.0,0.0,0.0),vec3f(-n.z,0.0,n.x)/max(horizN,1e-4),horizN>0.08);
  let isSlopedRoof=(matIdx==3||matIdx==5)&&abs(n.y)>0.15&&abs(n.y)<0.96&&horizN>0.08;
  let cY=cos(instYaw);
  let sY=sin(instYaw);
  let bP=vec3f(relP.x*cY-relP.z*sY,world.y,relP.x*sY+relP.z*cY);
  let bN=vec3f(n.x*cY-n.z*sY,n.y,n.x*sY+n.z*cY);
  let bDx=vec3f(dx.x*cY-dx.z*sY,dx.y,dx.x*sY+dx.z*cY);
  let bDy=vec3f(dy.x*cY-dy.z*sY,dy.y,dy.x*sY+dy.z*cY);
  let isTop=abs(bN.y)>select(0.88,0.62,matIdx==1||matIdx==6);
  let isWallX=abs(bN.x)>=abs(bN.z);
  let axisX=vec3f(cY,0.0,-sY);
  let axisZ=vec3f(sY,0.0,cY);
  var uv=vec2f(bP.x,-bP.y)*scale;
  var ddx=vec2f(bDx.x,-bDx.y)*scale;
  var ddy=vec2f(bDy.x,-bDy.y)*scale;
  var tanU=axisX;
  var tanV=vec3f(0.0,-1.0,0.0);
  if(isSlopedRoof){
    let slopeT=normalize(cross(tileTan,n));
    uv=vec2f(dot(relP,tileTan),dot(relP,slopeT))*scale;
    ddx=vec2f(dot(dx,tileTan),dot(dx,slopeT))*scale;
    ddy=vec2f(dot(dy,tileTan),dot(dy,slopeT))*scale;
    tanU=tileTan;
    tanV=slopeT;
  }else if(isTop){
    uv=vec2f(bP.x,bP.z)*scale;ddx=vec2f(bDx.x,bDx.z)*scale;ddy=vec2f(bDy.x,bDy.z)*scale;
    tanU=axisX;tanV=axisZ;
  }else if(isWallX){
    uv=vec2f(bP.z,-bP.y)*scale;ddx=vec2f(bDx.z,-bDx.y)*scale;ddy=vec2f(bDy.z,-bDy.y)*scale;
    tanU=axisZ;tanV=vec3f(0.0,-1.0,0.0);
  }
  // The planks of the timber texture lie along u. A post's grain is upright, and a beam's runs its length: where
  // the member is known to run the other way of this face (grain: 1 upright, 2 across the plot, 3 along it), the
  // texture is laid the other way.
  let turned=!isSlopedRoof&&((grain>0.5&&grain<1.5&&!isTop)||(grain>2.5&&isTop));
  if(turned){
    uv=uv.yx;ddx=ddx.yx;ddy=ddy.yx;
    let tmpT=tanU;tanU=tanV;tanV=tmpT;
  }
  return ArchUVFrame(uv,ddx,ddy,tanU,tanV,isSlopedRoof,isTop,isWallX,turned,cY,sY);
}
fn sampleArchMaterialPBR(matIdx:i32,world:vec3f,n:vec3f,dx:vec3f,dy:vec3f,scale:vec2f,lodFade:f32,instYaw:f32,grain:f32)->ArchPBR{
  let evenLayer=matIdx*2;
  let oddLayer=evenLayer+1;
  let wantNormal=lodFade>0.005;
  let f=archMaterialFrame(matIdx,world,n,dx,dy,scale,instYaw,grain);
  let bS=sampleArchLayerGrad(evenLayer,f.uv,f.ddx,f.ddy);
  let albedo=pow(max(bS.rgb,vec3f(0.01)),vec3f(2.2));
  if(!wantNormal){return ArchPBR(albedo,vec3f(0.0),bS.a,1.0,f.uv,f.ddx,f.ddy,f.tanU,f.tanV);}
  let nS=sampleArchNormalMip(oddLayer,f.uv,f.ddx,f.ddy);
  var tn=nS.rgb*2.0-1.0;
  // Architectural PBR normal maps use OpenGL +Y=up (-v); swapping u<->v negates both swapped axes.
  if(f.turned){tn=vec3f(-tn.y,-tn.x,tn.z);}
  let ao=mix(1.0,nS.a,lodFade);
  var normalOffset=vec3f(0.0);
  if(f.isSlopedRoof){
    normalOffset=(f.tanU*tn.x-f.tanV*tn.y)*lodFade;
  }else{
    var localNOff=vec3f(tn.x,tn.y,0.0);
    if(f.isTop){localNOff=vec3f(tn.x,0.0,-tn.y);}
    else if(f.isWallX){localNOff=vec3f(0.0,tn.y,tn.x);}
    localNOff*=lodFade;
    normalOffset=vec3f(localNOff.x*f.cY+localNOff.z*f.sY,localNOff.y,-localNOff.x*f.sY+localNOff.z*f.cY);
  }
  return ArchPBR(albedo,normalOffset,bS.a,ao,f.uv,f.ddx,f.ddy,f.tanU,f.tanV);
}
// A roof's shade and its age, the same for a building's continuum (js/wgsl/city-continuum.js) and its pieces.
fn cityRoofShade(root:vec4f,tone:f32)->f32{return 0.62+0.38*fract(tone*7.31+root.x*0.137+root.z*0.071);}
fn cityRoofAge(root:vec4f,tone:f32)->f32{return fract(tone*3.17+root.x*0.071+root.z*0.113);}
`;

const CITY_ORIENTED_DETAIL = /* wgsl */ `
fn landOrientedDetail(p:vec3f,n:vec3f,dx:vec3f,dy:vec3f,frequency:f32)->f32 {
  let an=abs(n);
  var uv=p.xz;var ddx=dx.xz;var ddy=dy.xz;
  if(an.x>an.y&&an.x>=an.z){uv=p.zy;ddx=dx.zy;ddy=dy.zy;}
  else if(an.z>an.y){uv=p.xy;ddx=dx.xy;ddy=dy.xy;}
  return landFilteredNoise(uv*frequency,landMaterialFootprint(ddx,ddy)*frequency);
}
fn landOrientedJoint(p:vec3f,n:vec3f,dx:vec3f,dy:vec3f)->f32 {
  let an=abs(n);
  var uv=p.xz;var ddx=dx.xz;var ddy=dy.xz;
  if(an.x>an.y&&an.x>=an.z){uv=p.zy;ddx=dx.zy;ddy=dy.zy;}
  else if(an.z>an.y){uv=p.xy;ddx=dx.xy;ddy=dy.xy;}
  return landFilteredFissure(uv*1.35,landMaterialFootprint(ddx,ddy)*1.35,.025,.11);
}
`;

// Extracted reusable surface blocks so TERRAIN_LAND and TERRAIN_CITY share 100% identical
// material math without forcing Apple Metal to compile and register-spill unused terrain/city branches.
const TERRAIN_LAND_MATERIAL_BLOCK = /* wgsl */ `
    let crownW1=footprint*0.105;let crownW2=footprint*0.046;
    let crownN1=landFilteredNoise(world.xz*0.105+vec2f(grain*0.75,-grain*0.55),crownW1);
    let crownN2=landFilteredNoise(world.xz*0.046+vec2f(-grain*0.45,grain*0.65),crownW2);
    gd=groundDetailAt(world,dx,dy,vec2f(grain,crownN2),vec2f(crownN2,crownN1));
    let breakup=gd.big.a*.8+gd.mid.a*.55+gd.fine.r*.22+gd.mid.r*.18;
    // Negative kind.y encodes geomorphic/satellite rocky coastal bedrock headlands & glaciated granite ledges!
    let coastRockRaw=select(0.0,clamp((-in.kind.y-0.02)/0.98,0.0,1.0),in.kind.x<0.5&&in.kind.y<-0.015);
    let coastRock=groundDetailEdge(coastRockRaw,breakup,gd.near);
    let rocky=max(groundDetailEdge(rocky,breakup,gd.near),coastRock);
    let canopyWeight=smoothstep(0.14,0.62,vegetation)*(1.0-rocky*0.85);
    // The crowns painted on far forest give way to the floor beneath them, where the real trees stand.
    let crownKeep=1.0-gd.near;
    // Bare slopes below about 50 degrees rest as loose stone; steeper faces, eroded ridge spines & glaciated coastal ledges expose local bedrock.
    let geo=unpackGeologyCode(nearTerrain.grid.w);
    let macroCav=textureSampleLevel(landLight,sampC,clamp(uv,vec2f(0.0),vec2f(1.0)),0.0).b*select(0.0,1.0,LAND.domain.w>0.05);
    let ridgeExpose=max(macroCav,0.0)*0.24;
    let cliff=max(groundDetailEdge(smoothstep(.19,.45,1.0-n.y+grain*.07+ridgeExpose),breakup,gd.near),coastRock*0.52);
    // Steep sea & inland cliffs (basalt, gneiss, chalk, limestone, sandstone) carry exposed local bedrock all the way up!
    // Gate cleanly above spring low-water datum so exposed low-tide ledges show authentic coastal bedrock instead of seabed mud!
    let tideL=tideState();
    let tideY=tideL.x;
    let tideRate=tideL.y;
    let tideHi=max(tideL.z,0.35);
    let tideLo=min(tideL.w,-0.35);
    let ebbDampY=select(tideY,mix(tideY,tideHi,clamp(-tideRate/0.35,0.0,0.92)),tideRate<-0.01);
    let worldAboveSea=world.y-tideY;
    let worldAboveDamp=world.y-ebbDampY;
    let coldCoast=max(smoothstep(0.40,0.82,rainWeather().w),geo.glaciated*0.85);
    let cliffBench=smoothstep(0.56,0.82,n.y)*smoothstep(tideHi+2.2,tideHi+6.8,world.y);
    let cliffGeoRock=cliff*geo.enabled*smoothstep(0.11,0.34,1.0-n.y+ridgeExpose*0.65)*select(1.0,0.28,geo.style==7u);
    let aboveSeaRock=smoothstep(tideLo-0.45,tideLo+0.25,world.y);
    let geoRock=max(coastRock,cliffGeoRock*(1.0-cliffBench*0.52))*aboveSeaRock;
    let screeWeight=groundDetailEdge(smoothstep(.10,.30,1.0-n.y+grain*.07),breakup,gd.near)*(1.0-canopyWeight)*(1.0-cliff*.45)*(1.0-geoRock*0.52);
    landScreeW=screeWeight;
    // Up close the detail texture has the stones, so this search, the dearest thing on the land, need not run.
    let screeFarFade=1.0-smoothstep(0.35,0.85,footprint);
    var scree=vec3f(0.0,1.0,0.0);
    if(screeWeight*screeFarFade>.01&&gd.near<1.0){let st=(1.0-gd.near)*screeFarFade;scree=vec3f(crownN1*st,mix(1.0,0.5+0.5*crownN2,st),0.18);}
    // Sand meeting grass ends blade by blade. Sand over bare earth just thins out, as drifted sand does.
    let sandEdge=groundDetailEdge(select(0.0,clamp((in.kind.y-0.02)/0.98,0.0,1.0),in.kind.x<0.5&&in.kind.y>0.015),gd.big.a*1.4+gd.mid.r*.2+gd.fine.r*.3,gd.near);
    let coastSand=mix(select(0.0,clamp((in.kind.y-0.02)/0.98,0.0,1.0),in.kind.x<0.5&&in.kind.y>0.015),sandEdge,smoothstep(.05,.2,(source.g-max(source.r,source.b))/max(source.g,.02)));
    var sandWet=0.0;
    let groundCover=landGroundCover(source,1.0-n.y,cliff,crownN1,crownN2,grain,scree.x,world.y-max(tideL.z,0.0),(1.0-canopyWeight)*(1.0-coastSand)*(1.0-geoRock*0.72*(1.0-cliffBench*0.65)),nearGround);
    let simDrought=clamp(simOmenState().z,0.0,1.0);
    let droughtStraw=mix(vec3f(0.18,0.135,0.058),vec3f(0.24,0.185,0.082),smoothstep(-0.35,0.35,crownN2+grain*0.35));
    source=mix(groundCover.rgb,droughtStraw,simDrought*groundCover.a*0.68*(1.0-coastSand));
    // Single stones dissolve with distance into tone, so far slopes never read as masonry.
    let screeNear=1.0-smoothstep(.04,.45,footprint);
    let screeMottle=crownN1*.2+crownN2*.3;
    // Grass hides most stones, leaving the mottling and only the palest as scattered rocks.
    let screeTone=screeWeight*(screeMottle*.5+(scree.x*mix(.1,.26,screeNear)-(1.0-scree.y)*mix(.03,.3,screeNear))*(1.0-groundCover.a*.65));
    let screeRelief=screeWeight*(scree.y-.5)*scree.z*mix(.06,.3,screeNear);
    // Ground and cliff projections keep metre-scale stone legible on slopes.
    // Two-dimensional analytic noise only; no 3D noise octave loop. Crowns and
    // bark never execute these ground-material evaluations.
    let isProceduralCoast=in.kind.x<0.5&&in.kind.y>0.015;
    let beachSand=coastSand;
    let rockKeep=1.0-beachSand*0.94;
    let effCanopy=canopyWeight*(1.0-beachSand);
    let blockWidth=materialWidth*.19;let blockWeight=landDetailWeight(blockWidth);
    // Within the detail's reach its fetches stand in for these noises, which pays for them.
    var blockNoise=gd.big.a*2.5;
    var stoneRaw=gd.big.a*1.2+gd.mid.a*1.2;
    var pores=gd.fine.a*1.5+gd.mid.g*.8;
    var fissure=0.0;
    if(gd.near<1.0){
      let far=1.0-gd.near;
      blockNoise+=crownN1*materialSeam*far;
      stoneRaw+=landFilteredNoise(materialUV*.82,materialWidth*.82)*materialSeam*far;
      pores+=stoneRaw*0.5;
      fissure=(1.0-smoothstep(.025,.11,abs(stoneRaw)))*landDetailWeight(materialWidth*1.7/.085)*rockKeep*materialSeam*far;
    }
    let blocks=blockNoise*blockWeight*rockKeep;
    let stone=stoneRaw*rockKeep;
    // Reuse the raw block noise, not its faded value, without another noise call.
    let coarseFissure=(1.0-smoothstep(.025,.09,abs(blockNoise)))*landDetailWeight(blockWidth/.065)*rockKeep*materialSeam*(1.0-gd.near);
    var baseSource=source;
    var swashGloss=0.0;
    var waterFilm=0.0;
    var cliffStrata=0.0;
    var ledgeStep=0.0;
    var cragFacet=0.0;
    var drainRelief=0.0;
    var shoreFoamTrace=0.0;
    var striaCreviceAO=0.0;
    var coastRockRough=0.76;
    var coastRockRelief=0.0;
    let tSw=F.camPos.w;
    let swHs=clamp(select(0.95,F.cascL[1].z,F.cascL[1].w>1.0)+F.windP[0].z*0.045,0.25,3.2);
    let swLen=clamp(select(95.0,F.cascL[1].w,F.cascL[1].w>1.0),30.0,300.0);
    let swK=clamp(6.2831853/swLen,0.055,0.11);
    let swOm=clamp(sqrt(9.81*swK)*1.65,1.35,2.05);
    let windP0=normalize(F.windP[0].xy+vec2f(1e-5,0.0));
    let swDir=select(windP0,vec2f(cos(F.windP[0].w),sin(F.windP[0].w)),abs(F.windP[0].w)>0.1);
    let swTang=vec2f(-swDir.y,swDir.x);
    let swashPhi=dot(world.xz,swDir)*swK-tSw*swOm+blockNoise*1.25;
    let swashTheta=swashPhi-0.55*cos(swashPhi);
    let swashSurge=0.5+0.5*sin(swashTheta);
    let swashDrain=smoothstep(0.08,0.86,-cos(swashPhi+0.32));
    let rockSplashTop=mix(1.35,3.20,clamp((swHs-0.4)/2.4,0.0,1.0))+blockNoise*0.30;
    let rockWetCeil=max(tideY+rockSplashTop,ebbDampY+0.55);
    let basalWetRock=rocky*rockKeep*(1.0-smoothstep(min(tideY+0.15,ebbDampY+0.15),rockWetCeil,world.y));
    if(basalWetRock>0.01&&worldAboveSea>-0.6&&world.y<rockWetCeil+0.4){
      let rockCasc=landFilteredNoise(vec2f(dot(world.xz,swTang)*0.85+stoneRaw*1.2,worldAboveSea*0.42+tSw*1.25),footprint*0.95);
      let rockRun=smoothstep(-0.02,0.58,rockCasc)*basalWetRock*(0.40+0.60*swashDrain);
      swashGloss=max(swashGloss,basalWetRock*(0.62+0.32*rockRun));
      drainRelief+=rockRun*0.006;
      shoreFoamTrace=max(shoreFoamTrace,smoothstep(0.36,0.74,rockCasc)*(1.0-smoothstep(0.05,1.25,worldAboveSea))*basalWetRock*swashSurge*0.42);
    }
    if(isProceduralCoast){
      // Swell-synchronized asymmetric swash run-up, receding glossy drainage film, and dragged sand/mud slurry streaks.
      // Uses spatially constant (swDir, swTang) so distant beaches never develop per-triangle normal facet stripes!
      let coastY=worldAboveSea+gd.big.a*.28;
      let coastYHi=world.y-tideHi+gd.big.a*.28;
      let gentle=(1.0-smoothstep(0.08,0.34,1.0-n.y));
      let sCross=dot(world.xz,-swDir);
      let sAlong=dot(world.xz,swTang);
      let cuspWave=sin(sAlong*0.045+blockNoise*1.5)*0.18;
      let swashRunup=clamp(0.18+0.26*swHs*(0.28+0.72*swashSurge)+cuspWave,-0.05,1.15);
      let swashHighMark=clamp(0.38+0.30*swHs+cuspWave*0.7,0.35,1.45);
      let ebbCapTop=max(tideY+swashHighMark,ebbDampY+0.35);
      let dryZone=smoothstep(tideLo-0.35,tideLo+0.65,world.y+gd.big.a*.28)*(1.0-smoothstep(1.85,3.45+stoneRaw*0.45,coastYHi))*gentle*beachSand;
      waterFilm=smoothstep(-0.95,-0.12,coastY)*(1.0-smoothstep(swashRunup-0.12,swashRunup+0.18,coastY))*gentle*beachSand;
      let capillaryZone=smoothstep(-0.85,-0.05,coastY)*(1.0-smoothstep(ebbCapTop-0.12,ebbCapTop+0.55+stoneRaw*0.18,world.y+gd.big.a*.28))*gentle*beachSand;
      let wrackD=(coastYHi-(0.65+0.25*swHs+stoneRaw*0.18))/0.16;
      let wrack=exp(-(wrackD*wrackD))*gentle*beachSand;
      let shoalZone=(1.0-smoothstep(-5.5,0.14,worldAboveSea))*gentle*beachSand;
      let shellGrit=max(0.0,pores-0.25)*landDetailWeight(materialWidth*5.4)*0.08*(1.0-waterFilm*0.7);
      // Climate-aware coastal sand: warm golden-coral sand on tropical/Mediterranean/outwash coasts,
      // cool weathered quartz-granite shingle on cold glaciated northern pocket coves (never neon orange in Maine!).
      let coldShingle=smoothstep(0.45,0.88,rainWeather().w)*geo.glaciated*select(1.0,0.25,geo.style==7u);
      let dryCoralSand=mix(vec3f(0.57,0.47,0.32),vec3f(0.28,0.26,0.23),coldShingle)*(1.0+stoneRaw*0.06+pores*0.035+shellGrit);
      let dampSand=mix(vec3f(0.32,0.25,0.175),vec3f(0.16,0.15,0.135),coldShingle)*(1.0+stoneRaw*0.04+pores*0.03);
      let wetSwashSand=mix(vec3f(0.20,0.16,0.11),vec3f(0.105,0.100,0.092),coldShingle)*(1.0+pores*0.02);
      let wrackTint=vec3f(0.13,0.11,0.07)*(1.0+stoneRaw*0.18);
      let shoalSand=mix(vec3f(0.32,0.26,0.18),vec3f(0.11,0.115,0.105),coldShingle)*(1.0+stoneRaw*0.05);
      // Organic curved backwash drainage rills strictly inside the active wet swash band (zero lines on dry sand!)
      let rillWarp=blockNoise*1.45+stoneRaw*0.75;
      let rillA=landFilteredNoise(vec2f(sAlong*0.58+rillWarp,sCross*0.24-tSw*0.85),footprint*0.65);
      let rillB=landFilteredNoise(vec2f(sAlong*1.55-rillWarp*0.8,sCross*0.48-tSw*1.15),footprint*1.45);
      let drainMask=waterFilm*(0.42+0.58*swashDrain);
      let rillFlow=smoothstep(-0.08,0.56,rillA*0.65+rillB*0.35)*drainMask;
      let slurryStreak=vec3f(0.16,0.125,0.085)*(1.0+rillB*0.12);
      baseSource=mix(baseSource,dryCoralSand,dryZone*0.86);
      baseSource=mix(baseSource,dampSand,capillaryZone*0.84);
      baseSource=mix(baseSource,wetSwashSand,waterFilm*0.92);
      baseSource=mix(baseSource,slurryStreak,rillFlow*0.42);
      baseSource=mix(baseSource,wrackTint,wrack*0.48);
      baseSource=mix(baseSource,shoalSand,shoalZone*0.68);
      swashGloss=max(capillaryZone*0.60,max(waterFilm*0.96,rillFlow*0.96));
      sandWet=max(capillaryZone,waterFilm);
      drainRelief+=(rillA*0.0042+rillB*0.0024)*drainMask*(1.0-smoothstep(0.15,1.2,footprint));
      let rimBand=smoothstep(swashRunup-0.30,swashRunup-0.04,coastY)*(1.0-smoothstep(swashRunup-0.02,swashRunup+0.10,coastY))*gentle*beachSand;
      let drainFil=smoothstep(0.38,0.78,rillA*0.6+rillB*0.4)*waterFilm*swashDrain;
      shoreFoamTrace=max(shoreFoamTrace,clamp(rimBand*smoothstep(0.05,0.62,rillB+0.25)*0.34+drainFil*0.28,0.0,0.44)*smoothstep(0.45,1.25,swHs));
    }
    if(geoRock>0.01){
      // Authentic Nano Banana 3 2K photographic coastal bedrock PBR (Pemaquid/Scottish gneiss, Acadia granite,
      // Dover white chalk & flint, volcanic basalt, red sandstone, continental limestone) — zero synthetic stripes!
      let effStyle=select(select(0u,1u,coldCoast>0.45),geo.style,geo.enabled>0.5);
      let cr=sampleCoastalRockPBR(effStyle,world,n,dx,dy,geo.strikeDir,footprint);
      var dryBedrock=cr.albedo;
      // Subtle broad geological weathering mottling across tens of meters so wide headlands read organically varied
      let broadMod=landFilteredNoise(world.xz*0.032+vec2f(4.2,-8.1),footprint*0.032);
      dryBedrock*=0.88+0.22*broadMod;
      // Authentic intertidal biological zonation anchored to local spring tidal envelope [tideLo..tideHi],
      // golden coastal splash-zone lichen (Xanthoria), cliff-bench moss, and live wet tide-band darkening!
      let tideBand=1.0-smoothstep(min(tideY-0.08,ebbDampY-0.08),max(tideY+rockSplashTop*0.76,ebbDampY+0.42),world.y);
      let algaeClump=smoothstep(0.16,0.68,landFilteredNoise(world.xz*0.095+vec2f(3.2,-7.8),footprint*0.11));
      let midAlgaeElev=smoothstep(tideLo+0.10,tideLo+0.55,world.y)*(1.0-smoothstep(tideHi+0.15,tideHi+0.95,world.y));
      let algaeSeep=coldCoast*midAlgaeElev*algaeClump*smoothstep(0.35,0.75,n.y);
      let emeraldAlgae=vec3f(0.036,0.082,0.022)*(0.82+0.36*broadMod);
      let surgeElev=smoothstep(tideLo-0.35,tideLo+0.05,world.y)*(1.0-smoothstep(tideHi-0.15,tideHi+0.45,world.y));
      let surgePatch=coldCoast*surgeElev*smoothstep(0.24,0.78,0.34+0.55*algaeClump);
      let surgeCol=mix(vec3f(0.048,0.056,0.024),vec3f(0.072,0.052,0.034),smoothstep(-0.35,0.45,broadMod));
      // Supralittoral golden-ochre maritime lichen (2..9 m above spring high tide) on salt-sprayed ledges
      let lichenElev=smoothstep(tideHi+1.4,tideHi+2.8,world.y)*(1.0-smoothstep(tideHi+6.5,tideHi+11.5,world.y));
      let lichenN=landFilteredNoise(world.xz*0.24+vec2f(-12.7,8.4),footprint*0.24);
      let lichenMask=lichenElev*smoothstep(0.22,0.62,n.y)*smoothstep(0.18,0.64,lichenN+broadMod*0.28)*(0.38+0.62*coldCoast)*(1.0-tideBand);
      let lichenCol=mix(vec3f(0.34,0.22,0.055),vec3f(0.24,0.25,0.12),smoothstep(-0.2,0.45,broadMod));
      // Damp cliff-bench & crevice emerald/olive moss clinging to upward ledges and recessed hollows above salt spray
      let mossElev=smoothstep(tideHi+2.4,tideHi+7.2,world.y);
      let mossCavity=clamp(0.45+(1.0-cr.ao)*0.75+clamp(-macroCav*2.0,0.0,0.45),0.0,1.0);
      let mossMask=mossElev*smoothstep(0.34,0.74,n.y)*smoothstep(0.06,0.58,algaeClump*0.65+mossCavity*0.55-0.25);
      let mossCol=mix(vec3f(0.055,0.095,0.032),vec3f(0.092,0.112,0.038),clamp(0.5+0.45*broadMod,0.0,1.0));
      // Keep tide-band darkening modest here since landSurface applies shoreWet & rainWetSurface cleanly once!
      var ledgeTint=mix(dryBedrock,dryBedrock*0.78,tideBand*0.72);
      ledgeTint=mix(ledgeTint,emeraldAlgae,algaeSeep*0.36);
      ledgeTint=mix(ledgeTint,surgeCol,surgePatch*0.28);
      ledgeTint=mix(ledgeTint,lichenCol,lichenMask*0.42);
      ledgeTint=mix(ledgeTint,mossCol,mossMask*0.52);
      baseSource=mix(baseSource,ledgeTint,geoRock*0.96);
      swashGloss=max(swashGloss,geoRock*tideBand*0.82);
      coastRockRough=mix(cr.roughness,0.92,mossMask*0.55);
      striaCreviceAO=(1.0-clamp(cr.ao,0.12,1.0))*geoRock;
      coastRockNormalOff=cr.normalOff*geoRock;
      coastRockRelief=cr.relief*geoRock;
    }
    // Seamless horizon coral-reef pavement on submerged tropical shallows (matches marine-flora.js reefField 1:1
    // so reefs extend continuously from 1 m to the 5 km aerial horizon with zero circular draw-distance cutoff!).
    if(world.y<tideLo-0.25&&world.y>-24.0){
      let bgRatioR=F.waterCol.b/max(F.waterCol.g,1e-4);
      let warmClear=(1.0-smoothstep(0.18,0.55,rainWeather().w))*(1.0-geo.glaciated)*smoothstep(1.25,1.80,bgRatioR);
      if(warmClear>0.02){
        let rLocal=world.xz-vec2f(nearTerrain.grid.y,nearTerrain.grid.z);
        let rWarp=vec2f(
          landFilteredNoise(rLocal*0.042+vec2f(5.1,-11.4),footprint*0.042),
          landFilteredNoise(rLocal*0.042+vec2f(-14.2,8.7),footprint*0.042)
        )*4.25;
        let rq=rLocal+rWarp;
        let rMac=0.5+0.5*landFilteredNoise(rq*0.068+vec2f(13.7,-9.2),footprint*0.068);
        let rMid=0.5+0.5*landFilteredNoise(rq*0.165+vec2f(-5.4,21.1),footprint*0.165);
        let rSlope=sqrt(max(0.0,1.0-n.y*n.y))/max(n.y,0.2);
        let rField=rMac*0.66+rMid*0.34+smoothstep(0.07,0.24,rSlope)*0.20;
        let rDepthMask=smoothstep(tideLo-0.30,tideLo-0.85,world.y)*(1.0-smoothstep(-16.0,-23.5,world.y));
        let reefSpur=smoothstep(0.46,0.62,rField)*rDepthMask*warmClear;
        let grassSpur=smoothstep(0.36,0.62,0.5+0.5*landFilteredNoise(rLocal*0.085+vec2f(-19.3,7.6),footprint*0.085))*(1.0-reefSpur)*smoothstep(tideLo-0.45,tideLo-1.1,world.y)*(1.0-smoothstep(-8.5,-13.0,world.y))*warmClear;
        let reefPave=mix(vec3f(0.036,0.040,0.024),vec3f(0.072,0.058,0.034),clamp(rMid,0.0,1.0));
        let grassBed=vec3f(0.042,0.072,0.036);
        baseSource=mix(baseSource,grassBed,grassSpur*0.48);
        baseSource=mix(baseSource,reefPave,reefSpur*0.86);
      }
    }
    let isRiverBank=in.kind.x>1.5&&in.kind.x<2.5;
    if(isRiverBank){
      let bankWet=clamp(in.kind.y,0.0,1.0);
      let bankLoam=vec3f(0.19,0.15,0.105)*(1.0+stoneRaw*0.09+pores*0.04);
      let bedShingle=vec3f(0.135,0.125,0.108)*(1.0+stoneRaw*0.18+pores*0.08);
      let mudSlurry=vec3f(0.115,0.092,0.062)*(1.0+stoneRaw*0.12);
      let sCrossR=dot(world.xz,-swDir);
      let sAlongR=dot(world.xz,swTang);
      let mudRill=smoothstep(-0.04,0.56,landFilteredNoise(vec2f(sAlongR*0.75+blockNoise*1.2,sCrossR*0.28-tSw*0.72),footprint*0.8))*smoothstep(0.32,0.90,bankWet)*(0.45+0.55*swashDrain);
      let loamMix=smoothstep(0.10,0.58,bankWet);
      let bedMix=smoothstep(0.55,0.92,bankWet);
      baseSource=mix(baseSource,bankLoam,loamMix*0.86);
      baseSource=mix(baseSource,bedShingle,bedMix*0.88);
      baseSource=mix(baseSource,mudSlurry,mudRill*0.46);
      swashGloss=max(swashGloss,smoothstep(0.32,0.88,bankWet)*0.84);
      waterFilm=max(waterFilm,smoothstep(0.60,0.95,bankWet)*0.72);
      sandWet=max(sandWet,smoothstep(0.30,0.90,bankWet));
      drainRelief+=mudRill*0.004*(1.0-smoothstep(0.15,1.2,footprint));
    }
    let steepCliffWall=smoothstep(0.24,0.62,1.0-n.y);
    let strataDetailW=landDetailWeight(footprint*0.45)*cliff*rockKeep*(1.0-geoRock*0.92);
    cliffStrata=(sin(world.y*1.95+blockNoise*2.4)*0.65+sin(world.y*4.8-stoneRaw*1.7)*0.35)*strataDetailW;
    ledgeStep=(smoothstep(-0.22,0.32,cliffStrata)-0.5)*strataDetailW;
    cragFacet=(abs(stoneRaw)-0.32)*landDetailWeight(materialWidth*0.82)*rocky*rockKeep*(1.0-steepCliffWall*geoRock*0.85);
    let rockTone=mix(vec3f(1.0),mix(vec3f(0.94,0.96,1.04),vec3f(1.06,1.01,0.92),clamp(0.5+0.5*cliffStrata,0.0,1.0)),rocky*rockKeep*0.55*(1.0-geoRock*0.85));
    // Dual-scale beach sand ripples: braided cross-shore swash ripples (smoothed under active water film) + fine wind ripples on dry berm
    // Wind and swash ripple only a gentle beach; sand cannot hold them on a hillside.
    let rippleW=landDetailWeight(materialWidth*0.45)*beachSand*(1.0-smoothstep(.05,.14,1.0-n.y));
    let waveRipple=sin(world.x*1.95+world.z*1.42+stoneRaw*2.8)*cos(world.x*0.58-world.z*0.76+stoneRaw*1.5)*(1.0-waterFilm*0.65);
    let windRipple=sin(world.x*3.3-world.z*2.1+pores*1.6)*(1.0-swashGloss);
    let sandRipple=(waveRipple*0.024+windRipple*0.014)*rippleW;
    // Baked distant canopy crown domes & inter-crown shadow pockets on forested terrain
    let crownSmooth=sqrt(crownN1*crownN1+0.06);
    let crownBillow=(crownSmooth*0.68+crownN2*0.32)*effCanopy*crownKeep;
    let crownGap=clamp(0.42-crownSmooth,0.0,0.42)*landDetailWeight(crownW1)*effCanopy*crownKeep;
    let crownBumpFade=1.0-smoothstep(0.35,1.4,footprint);
    let canopyTone=mix(vec3f(1.0),vec3f(1.0+crownN2*0.09,1.0+crownBillow*0.14,1.0-crownN2*0.06),effCanopy);
    let isoRockMod=mix(1.0,mix(0.36,0.06,steepCliffWall),geoRock);
    albedo=baseSource*rockTone*canopyTone*(1.0+screeTone*rockKeep+(blocks*.15+stone*0.11+cliffStrata*0.075+ledgeStep*0.06+cragFacet*0.05)*isoRockMod+pores*(0.055-beachSand*0.025)*isoRockMod+sandRipple+crownBillow*0.20-crownGap*0.42-(fissure*.085+coarseFissure*.095)*rocky*isoRockMod)*(1.0-basalWetRock*0.34*(1.0-geoRock*0.55));
    // Mid/Far Macro-Geology Normal Layer (24 m, 82 m, 210 m analytically footprint-filtered):
    // gives distant mountain flanks, escarpments, and volcanic buttresses crisp sculptural raking-sun relief!
    let camDistLand=distance(world,F.camPos.xyz);
    let macroGeoMask=smoothstep(16.0,75.0,camDistLand)*(1.0-smoothstep(2600.0,5600.0,camDistLand))*(0.44+0.56*rocky)*(1.0-beachSand);
    let mGeo24=landFilteredNoise(world.xz*(1.0/24.0)+vec2f(world.y*0.032,-world.y*0.022),footprint*(1.0/24.0));
    let mGeo82=landFilteredNoise(world.xz*(1.0/82.0)+vec2f(17.4,-9.2),footprint*(1.0/82.0));
    let mGeo210=landFilteredNoise(world.xz*(1.0/210.0)+vec2f(-23.1,14.8),footprint*(1.0/210.0));
    let macroGeoRelief=(mGeo24*0.38+mGeo82*0.72+mGeo210*0.92)*macroGeoMask;
    albedo*=1.0+(mGeo24*0.085+mGeo82*0.105)*macroGeoMask;
    let soil=stone*(0.025+vegetation*0.012)+pores*(0.006+vegetation*0.006)+sandRipple*0.42+(crownBillow*0.42-crownGap*0.32)*crownBumpFade+drainRelief;
    let rockRelief=(stone*0.15+blocks*.24+cliffStrata*0.048+ledgeStep*0.042+cragFacet*0.035-fissure*0.075-coarseFissure*.11)*isoRockMod+drainRelief;
    relief=screeRelief*rockKeep+mix(soil,rockRelief,rocky*rockKeep)+macroGeoRelief+coastRockRelief;
    // Thin receding swash foam lace clinging to wet beach sand & wave-drenched coastal rocks
    if(shoreFoamTrace>0.01){
      let swFoamAlb=mix(vec3f(0.76,0.75,0.72),vec3f(0.84,0.87,0.90),clamp(0.45+0.55*waterFilm,0.0,1.0));
      albedo=mix(albedo,swFoamAlb,shoreFoamTrace*0.72);
    }
    // Item 3: Valley/ridge macro cavity tone + soft multi-scale organic pasture/turf/heath mottling on open lowlands.
    let valleyT=clamp(-macroCav*1.65,0.0,0.52)*(1.0-beachSand);
    let ridgeT=clamp(macroCav*1.45,0.0,0.42)*(1.0-beachSand);
    albedo*=mix(vec3f(1.0),vec3f(0.84,0.87,0.80),valleyT)*mix(vec3f(1.0),vec3f(1.08,1.05,0.96),ridgeT);
    let turfFoot=footprint*0.018;
    let srcTopA=max(baseSource.r,max(baseSource.g,baseSource.b));
    let aridLand=smoothstep(0.055,0.165,(baseSource.r-baseSource.g)/max(srcTopA,0.02))*smoothstep(0.32,0.58,(baseSource.r-baseSource.b)/max(srcTopA,0.02))*smoothstep(0.09,0.22,baseSource.r)*(1.0-effCanopy*0.85);
    let turfFade=landDetailWeight(turfFoot)*(1.0-rocky)*(1.0-beachSand)*(1.0-effCanopy*0.68)*smoothstep(tideHi+1.6,tideHi+7.0,world.y)*(1.0-aridLand*0.95);
    if(turfFade>0.01){
      let mBroad=landFilteredNoise(world.xz*0.014+vec2f(11.3,-7.9),footprint*0.014);
      let mMid=landFilteredNoise(vec2f(world.x*0.031-world.z*0.024,world.x*0.024+world.z*0.031)+vec2f(crownN2,crownN1)*0.65,footprint*0.039);
      let mTuft=landFilteredNoise(vec2f(world.x*0.24+world.z*0.17,-world.x*0.17+world.z*0.24)+vec2f(-19.3,14.7),footprint*0.30);
      let mottle=clamp(0.5+0.34*mBroad+0.24*mMid,0.0,1.0);
      let drySlope=clamp(smoothstep(0.06,0.30,1.0-n.y)+ridgeT*0.6-valleyT*0.5,0.0,1.0);
      let pastureMask=clamp(groundCover.a,0.0,1.0);
      // Warm Mediterranean/temperate vs authentic cool boreal coastal heath/moss-olive sward
      let lushBase=mix(vec3f(0.062,0.122,0.038),vec3f(0.052,0.088,0.040),coldCoast);
      let oliveBase=mix(vec3f(0.118,0.128,0.048),vec3f(0.096,0.092,0.046),coldCoast);
      let dryOchre=mix(vec3f(0.185,0.150,0.068),vec3f(0.132,0.092,0.056),coldCoast);
      let lushPasture=mix(albedo*mix(vec3f(0.86,1.02,0.84),vec3f(0.82,0.92,0.84),coldCoast),lushBase,pastureMask*0.38);
      let olivePasture=mix(albedo*vec3f(1.02,1.01,0.84),oliveBase,pastureMask*0.34);
      var turfCol=mix(lushPasture,olivePasture,smoothstep(0.20,0.82,mottle));
      turfCol=mix(turfCol,mix(albedo*vec3f(1.08,1.00,0.82),dryOchre,0.46),drySlope*smoothstep(0.35,0.85,mottle)*0.48);
      turfCol*=1.0+mTuft*0.18*pastureMask;
      albedo=mix(albedo,turfCol,turfFade*mix(0.34,0.52,pastureMask));
      relief+=((mottle-0.5)*0.006+mTuft*0.010*pastureMask)*turfFade;
    }
    // Aeolian desert dune shading: wind-aligned asymmetric ripples on windward stoss slopes, smooth gravity-streaked
    // leeward slip faces, stratified desert sandstone outcrops, live wind-advected surface saltation shimmer & quartz sparkle.
    let desertMask=aridLand*(1.0-beachSand)*smoothstep(tideHi+0.4,tideHi+2.8,world.y);
    if(desertMask>0.01){
      let sandOpen=desertMask*(1.0-rocky*0.82);
      let dWind=normalize(F.windP[0].xy+vec2f(0.0001,0.0));
      let dCross=vec2f(-dWind.y,dWind.x);
      let dSpd=max(F.windP[0].z,4.8);
      let uW=dot(world.xz,dWind);
      let vW=dot(world.xz,dCross);
      let slopeXZ=length(n.xz);
      let windDot=dot(n.xz,dWind);
      // Leeward slip face (> ~14° facing downwind): smooth avalanche sand with vertical slide striations, ZERO wind ripples!
      let slipFace=smoothstep(0.11,0.30,windDot)*smoothstep(0.14,0.34,slopeXZ);
      let stossFace=1.0-slipFace;
      let crestRim=smoothstep(0.06,0.36,macroCav)*(1.0-rocky*0.75);
      // Meso-scale asymmetric static dune swells (λ ≈ 18 m) & braided windward sand ripples (λ ≈ 0.72 m & 0.32 m)
      let duneWarp=landFilteredNoise(world.xz*0.017+vec2f(7.1,-13.4),footprint*0.017)*4.2;
      let mesoP=uW*0.32+duneWarp;
      let mesoWave=sin(mesoP+0.58*sin(mesoP))*landDetailWeight(footprint*0.10)*sandOpen*stossFace;
      let ripWarp=landFilteredNoise(vec2f(uW*0.14,vW*0.19)+vec2f(-5.3,11.8),footprint*0.18)*2.85;
      let ripP1=uW*7.2+ripWarp;
      let ripP2=uW*14.8-ripWarp*0.95+vW*2.2;
      let ripW1=landDetailWeight(footprint*1.35)*sandOpen*stossFace*(1.0-smoothstep(0.18,0.42,slopeXZ));
      let ripW2=landDetailWeight(footprint*2.65)*sandOpen*stossFace*(1.0-smoothstep(0.12,0.30,slopeXZ));
      let asymRip=(sin(ripP1+0.52*sin(ripP1))*0.68+sin(ripP2+0.42*sin(ripP2))*0.32);
      let windRip=asymRip*(ripW1*0.72+ripW2*0.28);
      // Delicate down-slope gravity avalanche lines on smooth steep leeward slip faces
      let slipFlow=landFilteredNoise(vec2f(vW*1.9,uW*0.38)+vec2f(3.4,-9.1),footprint*0.95)*slipFace*sandOpen*landDetailWeight(footprint*0.55);
      // Live wind-advected surface saltation shimmer streaks skimming across windward faces & dune crests!
      let driftT=F.camPos.w*dSpd*0.34;
      let saltW=smoothstep(2.4,11.0,dSpd)*(0.28+0.72*crestRim+0.32*stossFace)*(1.0-slipFace*0.78)*sandOpen*(1.0-smoothstep(180.0,420.0,distance(world,F.camPos.xyz)));
      let saltA=smoothstep(0.08,0.72,landFilteredNoise(vec2f(uW*0.11-driftT*0.42,vW*0.52+duneWarp*0.25),footprint*0.38));
      let saltB=smoothstep(0.18,0.82,landFilteredNoise(vec2f(uW*0.24-driftT*0.76,vW*1.15-ripWarp*0.35),footprint*0.75));
      let saltVeil=saltA*(0.45+0.55*saltB)*saltW;
      // Subtle distance-damped sunlit silica/quartz micro-glint
      let halfV=normalize(normalize(F.camPos.xyz-world)+F.sunDir.xyz);
      let glintAlign=pow(max(dot(n,halfV),0.0),18.0)*step(0.05,F.sunDir.y);
      let glintCell=fract(sin(dot(floor(world.xz*18.0),vec2f(127.1,311.7)))*43758.5453);
      let quartzSparkle=smoothstep(0.92,0.99,glintCell)*glintAlign*sandOpen*(1.0-smoothstep(12.0,58.0,distance(world,F.camPos.xyz)))*0.26;
      // Warm golden-buff sunlit crests, rich warm ochre shaded slip faces, pale caliche reg patches & stratified outcrop shelves
      let calichePatch=smoothstep(0.22,0.70,landFilteredNoise(world.xz*0.058+vec2f(-14.2,9.7),footprint*0.058))*sandOpen;
      let crestGold=albedo*vec3f(1.10,1.03,0.90);
      let slipOchre=albedo*vec3f(0.90,0.80,0.66);
      let paleCaliche=mix(albedo,vec3f(0.56,0.46,0.30),0.30);
      var duneCol=mix(mix(crestGold,paleCaliche,calichePatch*0.36),slipOchre,slipFace*0.68);
      duneCol=mix(duneCol,vec3f(0.84,0.68,0.44),saltVeil*0.44)+vec3f(0.90,0.78,0.54)*quartzSparkle;
      albedo=mix(albedo,duneCol,sandOpen*0.68)*(1.0+mesoWave*0.055+windRip*0.036+slipFlow*0.018);
      relief+=(mesoWave*0.030+windRip*0.016+slipFlow*0.005)*sandOpen;
      // Wind-drifted golden sand pooling on horizontal shelves of desert bedrock outcroppings
      let outcropSandShelf=desertMask*rocky*smoothstep(0.54,0.86,n.y)*(0.5+0.5*landFilteredNoise(world.xz*0.14,footprint*0.14));
      albedo=mix(albedo,vec3f(0.56,0.43,0.24),outcropSandShelf*0.65);
    }
    // Item 4: Canopy-floor contact AO under dense forests beyond the real-time shadow-map range (260 m).
    let farCanopyAO=effCanopy*(1.0-landShadowCoverage(world));
    albedo*=1.0-farCanopyAO*0.24;
    ambientVisibility*=(1.0-crownGap*0.38)*(1.0-(fissure*0.22+coarseFissure*0.25)*rocky)*(1.0-striaCreviceAO*0.76)*(1.0-farCanopyAO*0.44);
    surfaceWet=max(swashGloss,basalWetRock*0.82);
    let baseRough=mix(mix(0.89+vegetation*0.03-effCanopy*0.05+pores*0.055-rocky*0.09,coastRockRough,geoRock),0.76+pores*0.03,beachSand);
    roughness=clamp(mix(baseRough,mix(0.18,0.055,waterFilm),surfaceWet),0.045,0.98);
    if(shoreFoamTrace>0.05){roughness=mix(roughness,0.52,shoreFoamTrace*0.65);}
    canopyBackscatter=effCanopy*0.18;
    if(gd.near>0.0){
      let look=groundDetailLook(gd,albedo,world,n,dx,dy,groundCover.a,coastSand,rocky,cliff,screeWeight,canopyWeight,sandWet);
      let geoKeep=clamp(geoRock*mix(0.74,0.98,steepCliffWall),0.0,0.98);
      albedo=mix(look.albedo,albedo,geoKeep);
      // Wet ground is glossy, and a bumped normal on it is exactly what makes sun glints flash. It stays smooth.
      relief+=look.relief*(1.0-geoRock*mix(0.58,0.95,steepCliffWall))*(1.0-smoothstep(.12,.45,max(surfaceWet,(1.0-smoothstep(.35,2.2,worldAboveDamp))*.45)));
      ambientVisibility*=mix(1.0,look.ao,gd.near*(1.0-geoRock*mix(0.62,0.95,steepCliffWall)));
      roughness=clamp(roughness+look.roughDelta*gd.near*(1.0-geoRock*mix(0.62,0.95,steepCliffWall))*(1.0-surfaceWet*0.85),0.045,0.98);
    }
    let windMask=clamp(groundCover.a,0.0,1.0)*(1.0-effCanopy)*(1.0-rocky)*(1.0-beachSand)*select(1.0,0.0,isRiverBank);
    let waveWeight=windMask*landDetailWeight(footprint/26.0)*(1.0-smoothstep(1400.0,2350.0,distance(world,F.camPos.xyz)));
    if(waveWeight>0.01){
      let wv=grassWindWave(world.xz,F.camPos.w,F.windP[0]);
      let crest=smoothstep(-0.35,0.75,wv.y);
      albedo*=mix(vec3f(1.0),mix(vec3f(0.90,0.94,0.88),vec3f(1.14,1.15,1.00),crest),waveWeight*0.72);
      relief+=wv.y*0.018*waveWeight;
      roughness=clamp(mix(roughness,0.58,max(0.0,wv.y)*waveWeight*0.35),0.07,0.98);
    }
`;

const TERRAIN_CITY_MATERIAL_BLOCK = /* wgsl */ `
  if(in.kind.x>=19.5){
    // Camera-projected photorealistic 1550 building texture atlas (u = in.kind.x - 20.0, v = in.kind.y)
    let photo=pow(textureSampleGrad(nearAlbedo,landSampler,bldgUV,bldgDx,bldgDy).rgb,vec3f(2.2));
    let detailA=landOrientedDetail(world,n,dx,dy,1.6);
    let luma=dot(photo,vec3f(0.299,0.587,0.114));
    albedo=photo*(0.96+detailA*0.06);
    relief=(luma-0.35)*0.028*detailFade+detailA*0.012*detailFade;
    roughness=clamp(0.90-luma*0.12,0.74,0.94);
    ambientVisibility=0.46+0.36*max(n.y,0.0);
  }else if(in.kind.x>=9.5){
    let kindSub=floor(max(in.kind.y-0.02,0.0));
    let portShade=clamp(select(in.kind.y,fract(in.kind.y),kindSub>=1.0&&in.kind.x<18.5&&abs(floor(in.kind.x+0.01)-14.0)>0.5),0.18,1.0);
    let aoVis=0.32+0.68*portShade;
    let shadeAlbedo=0.52+0.48*portShade;
    let instYaw=clamp((fract(in.kind.x)-0.02)/0.46,0.0,1.0)*PI;
    let camDist=distance(world,F.camPos.xyz);
    let microLodFade=(1.0-smoothstep(140.0,340.0,camDist))*detailFade;
    let archLodFade=(1.0-smoothstep(320.0,900.0,camDist))*detailFade;
    var detailA=0.0;
    var detailB=0.0;
    if(archLodFade>0.01){detailA=landOrientedDetail(texWorld,texN,texDx,texDy,1.45);}
    if(microLodFade>0.01){detailB=landOrientedDetail(texWorld+vec3f(7.3,3.1,11.9),texN,texDx,texDy,5.2);}
    var archNormalOffset=vec3f(0.0);
    var archMatIdx=8;
    var archScale=vec2f(0.65,0.65);
    if(in.kind.x<10.5){archMatIdx=0;archScale=vec2f(0.32,0.52);}
    else if(in.kind.x<11.5){archMatIdx=1;archScale=vec2f(0.46,0.52);}
    else if(in.kind.x<12.5){archMatIdx=2;archScale=vec2f(0.38,0.38);}
    else if(in.kind.x<13.5){archMatIdx=3;archScale=vec2f(0.62,0.68);}
    else if(in.kind.x<15.5){archMatIdx=5;archScale=vec2f(0.55,0.62);}
    else if(in.kind.x<16.5){archMatIdx=6;archScale=vec2f(0.42,0.42);}
    else if(in.kind.x<17.5){archMatIdx=7;archScale=vec2f(0.52,0.58);}
    else if(in.kind.x>=18.5){archMatIdx=2;archScale=vec2f(0.38,0.38);}
    // A building of a type (in.leafUV.y below -0.5): its ashlar in the courses of a house, not a fortress's.
    let typedBuilding=in.leafUV.y<-0.5;
    if(typedBuilding&&archMatIdx==1){archScale=vec2f(0.70,0.80);}
    let timberGrain=select(0.0,floor(in.leafUV.x+0.001),typedBuilding&&archMatIdx==0);
    var pbr=ArchPBR(vec3f(0.5),vec3f(0.0),0.8,1.0,vec2f(0.0),vec2f(0.0),vec2f(0.0),vec3f(1.0,0.0,0.0),vec3f(0.0,-1.0,0.0));
    if(in.kind.x<13.5||in.kind.x>=14.5){
      pbr=sampleArchMaterialPBR(archMatIdx,texWorld,texN,texDx,texDy,archScale,archLodFade,instYaw,timberGrain);
    }
    if(in.kind.x<10.5){
      // Kind 10: MaterialCraft-cooked dressed Iberian oak, weathered cedar & pitch-pine timber
      let timberLuma=dot(pbr.albedo,vec3f(0.299,0.587,0.114));
      let agedTimber=mix(vec3f(timberLuma),pbr.albedo,0.76)*vec3f(0.90,0.92,0.96);
      let timberCourse=fract(pbr.uv.y*3.2);
      let timberSeam=(1.0-smoothstep(0.02,0.08,min(timberCourse,1.0-timberCourse)))*archLodFade;
      let timberPlankVar=0.90+0.18*fract(sin(floor(pbr.uv.y*3.2)*91.7)*43758.5)*archLodFade;
      albedo=agedTimber*timberPlankVar*(1.0-timberSeam*0.36)*shadeAlbedo*(0.94+detailA*0.08+detailB*0.04);
      archNormalOffset=pbr.normalOffset*0.56;
      relief=(detailA*0.0036-timberSeam*0.008)*archLodFade;
      roughness=clamp(pbr.roughness-0.14+detailB*0.03+timberSeam*0.18,0.44,0.82);
      ambientVisibility=(0.44+0.34*max(n.y,0.0))*aoVis*pbr.ao;
      // Intertidal marine algae (anchored to spring high water), capillary wet darkening, and glossy splash sheen on dock pilings & water stairs (excluding canoes, kind.y > 0.85)
      let tideC=tideState();
      let ebbC=select(tideC.x,mix(tideC.x,max(tideC.z,0.35),clamp(-tideC.y/0.35,0.0,0.92)),tideC.y<-0.01);
      let seaSplashH=clamp(select(0.75,F.cascL[1].z,F.cascL[1].w>1.0)+F.windP[0].z*0.04,0.35,2.2);
      let timberSplashTop=mix(0.68,1.55,clamp((seaSplashH-0.35)/1.85,0.0,1.0))+detailA*0.16;
      let notCanoe=1.0-smoothstep(0.82,0.89,in.kind.y);
      let pilingTide=(1.0-smoothstep(max(tideC.z,0.12)-0.25,max(tideC.z,0.25)+min(1.10,timberSplashTop*0.72),world.y))*notCanoe*clamp(0.55+0.45*detailA,0.0,1.0);
      let pilingWet=(1.0-smoothstep(min(tideC.x,ebbC)+0.05,max(tideC.x+timberSplashTop,ebbC+0.35),world.y))*notCanoe;
      albedo=mix(albedo,vec3f(0.055,0.082,0.042),pilingTide*0.58);
      albedo*=mix(1.0,0.52,pilingWet);
      roughness=mix(mix(roughness,0.84,pilingTide*0.42),0.24,pilingWet*0.82);
      surfaceWet=max(surfaceWet,pilingWet*0.82);
    }else if(in.kind.x<11.5){
      // Kind 11: MaterialCraft-cooked coursed Pedra Lioz & coral-limestone ashlar masonry with close-range course micro-POM
      let tideQ=tideState();
      let ebbQ=select(tideQ.x,mix(tideQ.x,max(tideQ.z,0.35),clamp(-tideQ.y/0.35,0.0,0.92)),tideQ.y<-0.01);
      let vertWall=1.0-smoothstep(0.35,0.85,abs(n.y));
      let damp=smoothstep(max(tideQ.z,0.0)+0.2,max(tideQ.z,0.0)+3.8,world.y);
      let liozWarmth=vec3f(1.00,0.99,0.96);
      let stoneMacro=landOrientedDetail(texWorld*0.16+vec3f(5.1,1.7,-8.3),texN,texDx*0.16,texDy*0.16,1.0)*archLodFade;
      let slabCell=floor(pbr.uv*vec2f(2.0,3.0));
      let slabHash=fract(sin(dot(slabCell,vec2f(127.1,311.7)))*43758.5453)-0.5;
      let slabVar=1.0+slabHash*0.11*archLodFade+stoneMacro*0.09;
      let topWear=(1.0-vertWall)*smoothstep(-0.35,0.45,stoneMacro)*0.08*archLodFade;
      let pomFadeA=(1.0-smoothstep(18.0,54.0,camDist))*archLodFade;
      var courseRelief=0.0;
      var mortarSelfAO=mix(1.0,smoothstep(0.16,0.88,pbr.ao),0.34*archLodFade);
      if(pomFadeA>0.01){
        let vA=normalize(F.camPos.xyz-world);
        let vAT=vec2f(dot(vA,pbr.tanU),dot(vA,pbr.tanV))/max(abs(dot(vA,n)),0.35);
        let hA0=clamp(pbr.ao,0.0,1.0);
        let offA=clamp(-vAT*archScale*(1.0-hA0)*0.026*pomFadeA,vec2f(-0.038),vec2f(0.038));
        let pShift=sampleArchNormalMip(3,pbr.uv+offA,pbr.ddx,pbr.ddy);
        let hA1=clamp(pShift.a,0.0,1.0);
        courseRelief=(hA1-0.55)*0.024*pomFadeA;
        mortarSelfAO=mix(mortarSelfAO,smoothstep(0.16,0.88,min(hA0,hA1)),0.48*pomFadeA);
      }
      // Temper over-bright sunlit ashlar slabs with authentic warm Pedra Lioz mineral variation,
      // mortar-crevice shadow depth, local-floor tower/bastion base grounding, and horizontal quay traffic patina.
      let stoneMacro2=landOrientedDetail(texWorld*0.055+vec3f(-11.4,2.3,7.9),texN,texDx*0.055,texDy*0.055,1.0)*archLodFade;
      let slabVar2=1.0+slabHash*0.18*archLodFade+stoneMacro*0.12+stoneMacro2*0.09;
      let quayTraffic=(1.0-vertWall)*clamp(0.45+0.55*stoneMacro2+0.35*stoneMacro,0.0,1.0)*archLodFade;
      let quayDampPatch=(1.0-vertWall)*smoothstep(0.28,0.72,stoneMacro-stoneMacro2*0.5)*archLodFade;
      let stoneTint=mix(vec3f(0.73,0.70,0.64),vec3f(0.84,0.80,0.72),clamp(0.5+slabHash*1.1+stoneMacro2*0.35,0.0,1.0));
      let baseMortarAO=mix(1.0,smoothstep(0.14,0.86,pbr.ao),0.48*archLodFade);
      let effMortarAO=min(mortarSelfAO,baseMortarAO);
      var stoneBase=pbr.albedo*stoneTint*mix(vec3f(0.70,0.68,0.63),liozWarmth,damp)*slabVar2*(0.94+detailA*0.09+detailB*0.04)*effMortarAO*(1.0-topWear*1.35-quayTraffic*0.11);
      // Horizontal quay slabs gather salt grime, dark mortar grit, and cart/foot-traffic wear across wide expanses.
      stoneBase=mix(stoneBase,stoneBase*vec3f(0.78,0.76,0.71),quayDampPatch*0.32);
      // Vertical ashlar towers/keeps/walls receive local-floor plinth grime & ground contact shadow even when built above sea level.
      let wallLocalH11=select(99.0,max(0.0,-in.leafUV.y-1.0),in.leafUV.y<-0.5);
      let towerFootAO=(1.0-smoothstep(0.0,1.15+detailA*0.22,wallLocalH11))*vertWall*archLodFade;
      stoneBase*=mix(1.0,0.62,towerFootAO*0.72);
      let seaSplashH=clamp(select(0.75,F.cascL[1].z,F.cascL[1].w>1.0)+F.windP[0].z*0.04,0.35,2.2);
      let quaySplashTop=mix(0.65,1.65,clamp((seaSplashH-0.35)/1.85,0.0,1.0))+detailA*0.18;
      let tidalMoss=(1.0-smoothstep(max(tideQ.z,0.12)-0.25,max(tideQ.z,0.25)+min(1.15,quaySplashTop*0.72),world.y))*vertWall*clamp(0.55+0.45*detailA,0.0,1.0);
      let quayWet=(1.0-smoothstep(min(tideQ.x,ebbQ)+0.04,max(tideQ.x+quaySplashTop,ebbQ+0.35),world.y))*(0.55+0.45*vertWall);
      let fouledStone=mix(stoneBase,vec3f(0.075,0.120,0.048),tidalMoss*0.56);
      albedo=fouledStone*shadeAlbedo*mix(1.0,0.48,quayWet);
      archNormalOffset=pbr.normalOffset*mix(0.78,0.96,pomFadeA);
      relief=detailA*0.006*archLodFade+courseRelief;
      roughness=clamp(mix(pbr.roughness+(1.0-damp)*0.05+tidalMoss*0.10-topWear*1.4-quayDampPatch*0.10,0.22,quayWet*0.85),0.18,0.94);
      surfaceWet=max(surfaceWet,max(quayWet*0.86,quayDampPatch*0.16));
      ambientVisibility=(0.44+0.36*max(n.y,0.0))*aoVis*pbr.ao*effMortarAO*(1.0-towerFootAO*0.36);
      if(kindSub>0.5&&kindSub<1.5){
        // Sub 1 (lead_dome): Ottoman weathered pewter-lead dome sheeting with raised standing-seam ribs
        let seamU=atan2(texN.z,texN.x)*4.0;
        let seamRib=1.0-smoothstep(0.05,0.14,abs(fract(seamU*2.5)-0.5))*archLodFade;
        let patina=clamp(0.5+0.5*detailA,0.0,1.0);
        let leadCol=mix(vec3f(0.19,0.21,0.24),vec3f(0.32,0.34,0.36),patina*0.55+seamRib*0.25);
        albedo=leadCol*shadeAlbedo*(0.92+0.08*pbr.ao);
        archNormalOffset=pbr.normalOffset*0.26;
        relief=(seamRib*0.012+detailB*0.002)*archLodFade;
        roughness=clamp(0.44+patina*0.14-seamRib*0.08,0.32,0.62);
        surfaceWet=-0.16;
      }else if(kindSub>1.5&&kindSub<2.5){
        // Sub 2 (iznik_tile): 16th-century Ottoman & Islamic glazed Iznik turquoise-cobalt geometric tilework
        let tUV=pbr.uv*3.2;
        let tFw=max(length(pbr.ddx),length(pbr.ddy))*3.2;
        let tileFade=1.0-smoothstep(0.18,0.65,tFw);
        let fUV=fract(tUV)-0.5;
        let grout=1.0-smoothstep(0.42,0.48,max(abs(fUV.x),abs(fUV.y)));
        let diam=abs(fUV.x)+abs(fUV.y);
        let star=smoothstep(0.32,0.26,diam);
        let centerDot=smoothstep(0.13,0.09,length(fUV));
        let cobalt=vec3f(0.032,0.115,0.34);
        let turq=vec3f(0.045,0.335,0.375);
        let ivory=vec3f(0.76,0.74,0.68);
        let glazePattern=mix(mix(cobalt,turq,star),ivory,centerDot*0.85+smoothstep(0.36,0.41,diam)*0.35);
        let tileMean=vec3f(0.075,0.245,0.345);
        let glazed=mix(tileMean,mix(vec3f(0.36,0.35,0.32),glazePattern,grout),tileFade);
        albedo=glazed*shadeAlbedo*(0.95+0.05*detailA);
        archNormalOffset=pbr.normalOffset*0.22;
        relief=(grout*0.010+star*0.003)*tileFade*archLodFade;
        roughness=mix(0.68,0.20,grout*tileFade);
        surfaceWet=max(surfaceWet,0.42*grout*tileFade);
      }else if(kindSub>2.5&&kindSub<3.5){
        // Sub 3 (istrian_marble / Tura dressed limestone): carved warm travertine & golden-ivory monumental ashlar courses
        let marbleVein=0.5+0.5*sin((texWorld.x*1.7+texWorld.y*2.3+texWorld.z*1.3)+detailA*3.2);
        let courseBand=0.95+0.05*cos(texWorld.y*2.6+detailA*0.8);
        let marbleTone=mix(vec3f(0.67,0.60,0.48),vec3f(0.80,0.73,0.60),0.52+0.36*marbleVein)*courseBand;
        albedo=marbleTone*shadeAlbedo*(0.92+0.08*pbr.ao)*mortarSelfAO*mix(0.84,1.0,damp);
        archNormalOffset=pbr.normalOffset*0.48;
        relief=(courseBand-0.95)*0.12*archLodFade+detailA*0.004*archLodFade;
        roughness=clamp(0.48+detailB*0.08,0.38,0.66);
      }else if(kindSub>3.5){
        // Sub 4 (ishigaki_stone): Japanese battered dry-laid volcanic basalt castle masonry
        let blockCol=mix(vec3f(0.085,0.090,0.098),vec3f(0.165,0.162,0.155),clamp(0.5+detailA*0.65,0.0,1.0));
        let dryMoss=smoothstep(0.30,0.72,detailB)*(1.0-pbr.ao)*0.45;
        albedo=mix(blockCol*mortarSelfAO,vec3f(0.075,0.115,0.052),dryMoss)*shadeAlbedo;
        archNormalOffset=pbr.normalOffset*0.86;
        roughness=clamp(0.82+detailB*0.08,0.72,0.95);
      }
    }else if(in.kind.x<12.5){
      // Kind 12: MaterialCraft-cooked Iberian limewashed stucco & regional architectural plasters
      let damp=smoothstep(max(tideState().z,0.0)+0.5,max(tideState().z,0.0)+4.2,world.y);
      let wallVar=fract(instYaw*2.37+in.leafUV.x*1.73);
      let stLuma=dot(pbr.albedo,vec3f(0.299,0.587,0.114));
      let chalkBase=mix(vec3f(stLuma),pbr.albedo,0.58);
      let plasterTint=mix(vec3f(0.77,0.75,0.70),vec3f(0.74,0.67,0.57),smoothstep(0.32,0.92,wallVar)*0.58);
      let wallLocalH12=max(0.0,-in.leafUV.y-1.0);
      let wallUpright12=1.0-smoothstep(0.35,0.75,abs(n.y));
      let plinthMask12=(1.0-smoothstep(0.65,0.95+detailA*0.18,wallLocalH12))*wallUpright12*step(kindSub,0.5)*step(in.leafUV.y,-0.5);
      let plinthJoint12=landOrientedJoint(texWorld*1.15,texN,texDx*1.15,texDy*1.15)*archLodFade;
      var warmStucco=chalkBase*mix(vec3f(0.58,0.56,0.52),plasterTint,damp);
      let rubbleStone12=vec3f(0.35,0.33,0.30)*(0.92+detailA*0.14-plinthJoint12*0.26);
      warmStucco=mix(warmStucco,rubbleStone12,plinthMask12*0.72);
      albedo=warmStucco*shadeAlbedo*(0.93+detailA*0.09+detailB*0.04);
      archNormalOffset=pbr.normalOffset*0.58;
      relief=detailA*0.008*archLodFade;
      roughness=clamp(pbr.roughness+detailB*0.04,0.74,0.94);
      ambientVisibility=(0.48+0.36*max(n.y,0.0))*aoVis*pbr.ao;
      if(kindSub>0.5&&kindSub<1.5){
        // Sub 1 (venetian_plaster): Aged Venetian coral-ochre / rose terracotta intonaco palazzo plaster
        let venBase=mix(vec3f(0.64,0.34,0.20),vec3f(0.70,0.47,0.24),smoothstep(0.25,0.85,wallVar));
        let saltWash=mix(vec3f(0.58,0.54,0.48),venBase,damp);
        albedo=chalkBase*saltWash*shadeAlbedo*(0.94+detailA*0.09+detailB*0.04);
      }else if(kindSub>1.5){
        // Sub 2 (namako_kabe): Japanese black-tile & raised white shikkui mortar diamond wainscot
        let nUV=pbr.uv*2.8;
        let rotUV=vec2f(nUV.x+nUV.y,nUV.x-nUV.y)*0.70710678;
        let nFw=max(length(pbr.ddx),length(pbr.ddy))*3.4;
        let nFade=1.0-smoothstep(0.16,0.55,nFw);
        let dRib=min(abs(fract(rotUV.x)-0.5),abs(fract(rotUV.y)-0.5));
        let rib=1.0-smoothstep(0.055,0.115+nFw*0.35,dRib);
        let slateTile=vec3f(0.068,0.072,0.080)*(0.94+0.08*detailA);
        let whiteRib=vec3f(0.72,0.71,0.67);
        let pat=mix(vec3f(0.21,0.21,0.21),mix(slateTile,whiteRib,rib),nFade);
        albedo=pat*shadeAlbedo*(0.92+0.08*pbr.ao);
        relief=(rib*0.018+detailA*0.003)*nFade*archLodFade;
        roughness=mix(0.62,0.86,rib);
      }
    }else if(in.kind.x<13.5){
      // Kind 13: MaterialCraft-cooked weathered Iberian clay barrel roof tiles with 3-step analytic barrel-pantile POM
      let horizLen=length(n.xz);
      let eaveDir=select(vec3f(1.0,0.0,0.0),vec3f(-n.z,0.0,n.x)/max(horizLen,1e-4),horizLen>0.08);
      let slopeDir=normalize(cross(eaveDir,n));
      let pomFadeT=(1.0-smoothstep(18.0,44.0,camDist))*microLodFade;
      var pantileWorld=world;
      var pantileAO=1.0;
      var pantileRelief=0.0;
      if(pomFadeT>0.01){
        let vT=normalize(F.camPos.xyz-world);
        let vDotN=max(abs(dot(vT,n)),0.32);
        let vAlongEave=dot(vT,eaveDir)/vDotN;
        let vAlongSlope=dot(vT,slopeDir)/vDotN;
        var ePos=dot(world,eaveDir);
        var sPos=dot(world,slopeDir);
        let stepD=0.022*pomFadeT;
        for(var ps=0;ps<3;ps++){
          let barrelH=0.5+0.5*cos(ePos*13.4+detailA*0.35);
          let lapH=1.0-fract(sPos*2.6);
          let hTile=clamp(barrelH*0.72+lapH*0.28,0.0,1.0);
          let shift=(1.0-hTile)*stepD;
          ePos+=clamp(vAlongEave,-1.4,1.4)*shift;
          sPos+=clamp(vAlongSlope,-1.4,1.4)*shift;
        }
        let finalBarrel=0.5+0.5*cos(ePos*13.4+detailA*0.35);
        let finalLap=fract(sPos*2.6);
        let underLip=1.0-smoothstep(0.0,0.18,finalLap);
        pantileAO=mix(1.0,0.58+0.42*finalBarrel*(1.0-underLip*0.45),pomFadeT*0.72);
        pantileRelief=((finalBarrel-0.5)*0.028-underLip*0.020)*pomFadeT;
        pantileWorld=world+eaveDir*(ePos-dot(world,eaveDir))+slopeDir*(sPos-dot(world,slopeDir));
      }
      let flute=landFilteredWave(pantileWorld,dx,dy,eaveDir*13.4,detailA*0.35)*microLodFade;
      let slopeCoord=dot(pantileWorld,slopeDir)*2.6;
      let slopeDx=dot(dx,slopeDir)*2.6;
      let slopeDy=dot(dy,slopeDir)*2.6;
      let courseWave=landFilteredCourse(slopeCoord,slopeDx,slopeDy,1.8);
      let courseStep=max(0.0,courseWave-0.26)*archLodFade;
      let rawTile=pbr.albedo*shadeAlbedo*(0.96+detailA*0.07+flute*0.032-courseStep*0.055)*pantileAO;
      // Temper neon-orange kiln saturation into realistic earthy sun-baked clay sienna & dusty terracotta;
      // Sub 1 (kawara_tile): smoked silver-charcoal Japanese glazed ceramic pantiles with crisp barrel-tile POM!
      let tileLuma=dot(rawTile,vec3f(0.299,0.587,0.114));
      if(kindSub>0.5){
        let kawaraSlate=vec3f(tileLuma)*vec3f(0.42,0.45,0.50)*(0.92+0.12*flute);
        let mortarEdge=smoothstep(0.20,0.55,courseStep)*0.12;
        albedo=mix(kawaraSlate,vec3f(0.42,0.43,0.42),mortarEdge);
      }else{
        albedo=mix(vec3f(tileLuma)*vec3f(1.08,0.88,0.74),rawTile*vec3f(0.84,0.88,0.96),0.48);
        // A city's roofs are not of one firing: muted terracotta, bleached buff-clay, weathered brown umber, and grey lichen.
        if(in.leafUV.y<-0.5){
          let age=in.leafUV.x;
          let grey=dot(albedo,vec3f(0.3,0.5,0.2));
          let kilnShift=fract(age*7.91+0.23);
          let kilnTint=mix(vec3f(0.96,0.82,0.68),vec3f(1.12,0.92,0.74),kilnShift);
          albedo*=kilnTint;
          // Old tile browns and loses its chroma; lichen greys the oldest; sun-bleached tiles turn dusty tan.
          albedo=mix(albedo,grey*vec3f(1.06,0.88,0.72),smoothstep(0.20,0.90,age)*0.68);
          albedo=mix(albedo,grey*vec3f(0.94,0.96,0.86),smoothstep(0.45,0.98,fract(age*5.3))*(0.32+0.22*detailA));
          albedo=albedo*mix(1.04,0.80,fract(age*3.7));
        }
      }
      archNormalOffset=pbr.normalOffset*0.72+eaveDir*(-sin(dot(pantileWorld,eaveDir)*13.4+detailA*0.35)*0.24*pomFadeT);
      relief=detailA*0.003*archLodFade+pantileRelief;
      roughness=clamp(select(pbr.roughness+detailB*0.03,0.48+detailB*0.06,kindSub>0.5),0.40,0.82);
      ambientVisibility=(0.48+0.36*max(n.y,0.0))*aoVis*pbr.ao*pantileAO;
    }else if(in.kind.x<14.5){
      // Kind 14: MaterialCraft-cooked 16th-century leaded-glass casements (vidrieras emplomadas) & deep arched portals
      let isGlazedWindow=in.kind.y>0.25;
      if(isGlazedWindow){
        // Deep recessed masonry reveal + parallax-shifted interior room behind leaded diamond glass.
        let horizLenW=length(n.xz);
        let winRight=select(vec3f(1.0,0.0,0.0),vec3f(-n.z,0.0,n.x)/max(horizLenW,1e-4),horizLenW>0.08);
        let winUp=vec3f(0.0,1.0,0.0);
        let vW=normalize(F.camPos.xyz-world);
        let vWN=max(abs(dot(vW,n)),0.26);
        let vWin=clamp(vec2f(dot(vW,winRight),-dot(vW,winUp))/vWN,vec2f(-1.6),vec2f(1.6));
        let parallaxFade=(1.0-smoothstep(24.0,75.0,camDist))*archLodFade;
        // Recessed stone jamb & lintel cavity: viewing obliquely exposes the deep side stone reveal.
        let revealUV=winUV+vWin*(0.11*parallaxFade);
        let inReveal=step(0.04,revealUV.x)*step(revealUV.x,0.96)*step(0.04,revealUV.y)*step(revealUV.y,0.96);
        let jambHit=(1.0-inReveal)*parallaxFade;
        let sillLip=(1.0-smoothstep(0.87,0.96,winUV.y));
        let topLintelAO=mix(0.42,1.0,smoothstep(0.02,0.26,winUV.y));
        // Interior parallax room coordinate shifted deeper behind glass plane.
        let roomUV=clamp(winUV+vWin*(0.28*parallaxFade),vec2f(0.03),vec2f(0.97));
        let bWin=sampleArchLayerGrad(8,roomUV,winDx,winDy);
        let nWin=sampleArchLayerGrad(9,winUV,winDx,winDy);
        let winAlbedo=pow(max(bWin.rgb,vec3f(0.01)),vec3f(2.2));
        let winRough=bWin.a;
        let winAO=mix(1.0,nWin.a,archLodFade);
        let tnWin=nWin.rgb*2.0-1.0;
        let winShade=0.84-0.14*winUV.y;
        // Crisp window-aligned timber casement border, central mullion (u=0.50), transom (v=0.38) & diamond lead cames
        let borderDist=min(min(winUV.x,1.0-winUV.x),min(winUV.y,1.0-winUV.y));
        let outerFrame=1.0-smoothstep(0.075,0.098,borderDist);
        let mullion=1.0-smoothstep(0.028,0.044,abs(winUV.x-0.50));
        let transom=1.0-smoothstep(0.026,0.042,abs(winUV.y-0.38));
        let woodFrame=max(outerFrame,max(mullion,transom))*archLodFade;
        let cameFoot=max(length(winDx),length(winDy))*4.0;
        let cameFade=(1.0-smoothstep(0.18,0.55,cameFoot))*microLodFade;
        let dA=abs(fract((winUV.x+winUV.y)*3.0)-0.5);
        let dB=abs(fract((winUV.x-winUV.y)*3.0)-0.5);
        let leadCame=(1.0-smoothstep(0.032,0.058,min(dA,dB)))*cameFade*(1.0-woodFrame);
        let frameMask=clamp(max(woodFrame,leadCame*0.85),0.0,1.0);
        // Subtle parallax room depth (shadowed ceiling, dim back wall, warm wooden floor glow).
        let roomCavity=mix(vec3f(0.55,0.52,0.48),vec3f(1.02,0.92,0.78),smoothstep(0.15,0.85,roomUV.y))*topLintelAO;
        let roomDepth=winAlbedo*roomCavity*(0.66+0.34*winShade);
        let jambStone=vec3f(0.28,0.26,0.23)*topLintelAO*(0.72+0.28*sillLip);
        let woodCol=vec3f(0.082,0.056,0.036)*(0.75+0.25*winShade);
        let leadCol=vec3f(0.095,0.092,0.088)*(0.75+0.25*winShade);
        let paneInterior=mix(mix(roomDepth,leadCol,leadCame),jambStone,jambHit*0.78);
        albedo=mix(paneInterior,woodCol,woodFrame);
        let jambN=winRight*clamp(-vWin.x,-1.0,1.0)*0.45*jambHit;
        archNormalOffset=(winRight*tnWin.x-winUp*tnWin.y)*0.45*archLodFade+jambN;
        relief=frameMask*0.005-jambHit*0.006;
        roughness=mix(mix(winRough*0.78,0.82,jambHit),mix(0.48,0.68,woodFrame),frameMask);
        surfaceWet=0.72*(1.0-frameMask*0.88)*(1.0-jambHit*0.90);
        mirrorSpread=smoothstep(.04,.4,length(dx)+length(dy))*.03;
        ambientVisibility=(0.46+0.34*winShade)*winAO*mix(topLintelAO,1.0,woodFrame*0.5);
        let isWinVacant=in.leafUV.x<-0.5;
        let dmgIntact=select(1.0-clamp(structDmg*2.2,0.0,1.0),0.0,isWinVacant);
        if(isWinVacant){
          let plank=0.88+0.12*sin(winUV.y*48.0+winUV.x*6.0)*microLodFade;
          albedo=mix(vec3f(0.11,0.088,0.062)*plank*(0.75+0.25*winShade),woodCol,frameMask*0.8);
          roughness=0.86;
          surfaceWet=0.0;
        }
        if(F.sunDir.y<0.10&&dmgIntact>0.01){
          let winId=floor(world.x*0.35+world.z*0.35)*31.7+floor(world.y*0.32)*73.1;
          let winSeed=fract(sin(winId)*43758.5453);
          let candleSched=landNightWindowFactor(F.sunDir.xyz,winSeed)*dmgIntact;
          if(candleSched>0.001){
            let flicker=0.86+0.09*sin(F.camPos.w*5.4+winSeed*19.0)+0.05*cos(F.camPos.w*13.1-winSeed*29.0);
            let paneGlow=(0.55+0.45*(1.0-roomUV.y))*(1.0-frameMask*0.90)*(1.0-jambHit*0.75);
            let candleExp=1.0/max(F.post.x,1.0);
            landWindowEmission=vec3f(0.36,0.155,0.034)*(candleSched*flicker*paneGlow*candleExp*(0.65+0.35*winSeed));
          }
        }
      }else{
        let cY=cos(instYaw);let sY=sin(instYaw);
        let hCoord=(world.x*cY-world.z*sY);
        let hDx=(dx.x*cY-dx.z*sY);
        let hDy=(dy.x*cY-dy.z*sY);
        let rejaX=max(0.0,landFilteredCourse(hCoord*3.4,hDx*3.4,hDy*3.4,2.0)-0.34);
        let rejaY=max(0.0,landFilteredCourse(world.y*2.2,dx.y*2.2,dy.y*2.2,1.8)-0.34);
        let rejaWave=clamp(0.62*rejaX+0.48*rejaY,0.0,1.0)*archLodFade;
        albedo=vec3f(0.048,0.040,0.033)*(1.0-0.22*rejaWave)*portShade*(1.0+detailB*0.08);
        relief=(detailB*0.004+rejaWave*0.006)*archLodFade;
        roughness=mix(0.84,0.48,rejaWave);
        ambientVisibility=0.14+0.12*portShade;
      }
    }else if(in.kind.x<15.5){
      // Kind 15: MaterialCraft-cooked layered palm-thatch & bundled reed/straw roof
      albedo=pbr.albedo*shadeAlbedo*(0.96+detailA*0.08+detailB*0.04);
      if(in.leafUV.y<-0.5){
        let age=in.leafUV.x;
        let grey=dot(albedo,vec3f(0.3,0.5,0.2));
        // Fresh straw is warm gold; weathered thatch darkens to peat-brown and silvers with moss.
        albedo=mix(albedo*vec3f(1.10,1.03,0.84),grey*vec3f(0.92,0.86,0.74),smoothstep(0.22,0.92,age)*0.64);
        albedo=albedo*mix(1.06,0.82,fract(age*4.1));
      }
      archNormalOffset=pbr.normalOffset*0.60;
      relief=detailA*0.004*archLodFade;
      roughness=clamp(pbr.roughness,0.82,0.95);
      ambientVisibility=(0.44+0.36*max(n.y,0.0))*aoVis*pbr.ao;
    }else if(in.kind.x<16.5){
      // Kind 16: MaterialCraft-cooked granite & river-cobble calçada / empedrado pavement.
      // Albedo is trilinearly mipmapped by sampleArchLayerGrad across 6 mip levels; only normal/bump
      // relief needs early derivative damping to prevent grazing-angle specular shimmer.
      let cobbleAniso=max(length(dx),length(dy));
      let cobbleBumpFade=archLodFade*(1.0-smoothstep(0.035,0.14,cobbleAniso))*smoothstep(0.06,0.28,max(abs(n.y),0.12));
      albedo=pbr.albedo*shadeAlbedo*(0.96+detailA*0.05*archLodFade+detailB*0.03*archLodFade);
      archNormalOffset=pbr.normalOffset*0.44*cobbleBumpFade;
      relief=detailA*0.003*cobbleBumpFade;
      roughness=clamp(mix(0.84,pbr.roughness,archLodFade),0.68,0.92);
      ambientVisibility=(0.48+0.36*max(n.y,0.0))*aoVis*mix(1.0,pbr.ao,0.68*archLodFade);
    }else if(in.kind.x<17.5){
      // Kind 17: MaterialCraft-cooked paper-birch & cedar bark sheathing
      albedo=pbr.albedo*shadeAlbedo*(0.96+detailA*0.07+detailB*0.04);
      archNormalOffset=pbr.normalOffset*0.50;
      relief=detailA*0.004*archLodFade;
      roughness=clamp(pbr.roughness,0.70,0.90);
      ambientVisibility=(0.48+0.36*max(n.y,0.0))*aoVis*pbr.ao;
    }else if(in.kind.x<18.5){
      // Kind 18: MaterialCraft-cooked sand-cast ordnance iron (sub 0) & hammered gilded architectural bronze (sub 1)
      let bareIron=clamp(0.18+detailA*0.14+max(0.0,n.y)*0.08-max(0.0,-detailB)*0.08,0.06,0.34);
      if(kindSub>0.5){
        albedo=vec3f(0.78,0.56,0.16)*(0.86+0.14*bareIron)*(0.74+0.26*portShade);
        archNormalOffset=pbr.normalOffset*0.24;
        relief=(detailA*0.002+detailB*0.002)*archLodFade;
        roughness=clamp(0.30+detailB*0.05,0.22,0.42);
        surfaceWet=-0.48;
      }else{
        albedo=pbr.albedo*(0.75+0.25*bareIron)*(0.68+0.32*portShade);
        archNormalOffset=pbr.normalOffset*0.48;
        relief=(detailA*0.003+detailB*0.003)*archLodFade;
        roughness=clamp(pbr.roughness-bareIron*0.12,0.44,0.74);
        surfaceWet=-0.08;
      }
      ambientVisibility=(0.46+0.38*max(n.y,0.0))*aoVis*pbr.ao;
    }else{
      // Kind 19: a city house's wall. Limewash over rubble, tinted house by house, with its
      // windows and door counted out along the wall: in.leafUV is bays across and storeys up.
      // Upper multiples of 16 in floor(in.kind.y) pack real C&C maintenance state:
      //   bit 0 = vacant (boarded shutters, dark windows, dusty grime), bit 1 = weathered/neglected, bit 2 = freshly repaired.
      let rawTint=floor(in.kind.y);
      let maintBits=u32(max(0.0,floor(rawTint/16.0)));
      let tint=rawTint-f32(maintBits)*16.0;
      let isVacant=(maintBits&1u)!=0u;
      let isWorn=(maintBits&2u)!=0u;
      let isRepaired=(maintBits&4u)!=0u;
      let tone=0.72+0.28*fract(in.kind.y);
      var wash=vec3f(0.77,0.75,0.71);
      // Past the washes, the paints of a street's cloth and boards (js/old-world-buildings.js CITY_PAINT); past
      // those, the leaf laid on a sign's picture: gold, silver and bronze, a metal to the light.
      let leaf=tint>10.5;
      if(tint>12.5){wash=vec3f(0.42,0.25,0.11);}
      else if(tint>11.5){wash=vec3f(0.66,0.66,0.64);}
      else if(tint>10.5){wash=vec3f(0.78,0.55,0.16);}
      else if(tint>9.5){wash=vec3f(0.085,0.075,0.068);}
      else if(tint>8.5){wash=vec3f(0.24,0.165,0.105);}
      else if(tint>7.5){wash=vec3f(0.095,0.185,0.045);}
      else if(tint>6.5){wash=vec3f(0.48,0.36,0.14);}
      else if(tint>5.5){wash=vec3f(0.060,0.135,0.300);}
      else if(tint>4.5){wash=vec3f(0.38,0.085,0.055);}
      else if(tint>3.5){wash=vec3f(0.62,0.61,0.58);}
      else if(tint>2.5){wash=vec3f(0.74,0.64,0.58);}
      else if(tint>1.5){wash=vec3f(0.76,0.68,0.56);}
      else if(tint>0.5){wash=vec3f(0.75,0.72,0.66);}
      let damp=max(smoothstep(0.5,4.2,world.y),step(4.5,tint));
      let wallLocalH=select(max(0.0,-in.leafUV.y-1.0),in.leafUV.y*3.1,in.leafUV.y>=0.0);
      let footDamp=1.0-smoothstep(0.0,1.45,wallLocalH);
      let wallUpright=1.0-smoothstep(0.35,0.75,abs(n.y));
      // Grounded dressed-stone/rubble masonry plinth along the lowest 0.92 m of vertical limewashed facades:
      // eliminates sterile "white cardboard box" foundations across every city & colonial port skyline.
      let plinthMask=(1.0-smoothstep(0.68,0.98+detailA*0.18,wallLocalH))*wallUpright*step(tint,4.5);
      let plinthEdgeShadow=smoothstep(0.84,0.96,wallLocalH)*(1.0-smoothstep(0.96,1.18,wallLocalH))*wallUpright*step(tint,4.5);
      let plinthJoint=landOrientedJoint(texWorld*1.15,texN,texDx*1.15,texDy*1.15)*archLodFade;
      let stBaseLuma=dot(pbr.albedo,vec3f(0.299,0.587,0.114));
      let neutralPlaster=mix(vec3f(stBaseLuma),pbr.albedo,select(0.62,0.78,tint>4.5));
      var stucco=neutralPlaster*wash*mix(vec3f(0.68,0.66,0.62),vec3f(0.93,0.92,0.88),damp)*mix(1.0,0.72,footDamp*wallUpright*step(tint,4.5));
      let rubbleStone=vec3f(0.34,0.32,0.29)*(0.92+detailA*0.14-plinthJoint*0.26);
      stucco=mix(stucco,rubbleStone,plinthMask*0.72)*(1.0-plinthEdgeShadow*0.14);
      albedo=stucco*tone*(0.92+detailA*0.10+detailB*0.045);
      if(isVacant||isWorn){
        let grime=clamp(0.42+0.58*detailA,0.0,1.0);
        albedo=mix(albedo,albedo*vec3f(0.74,0.73,0.66)+vec3f(0.010,0.015,0.006),select(0.32,0.48,isVacant)*grime);
      }else if(isRepaired){
        albedo=min(albedo*vec3f(1.06,1.05,1.03),vec3f(0.84));
      }
      archNormalOffset=pbr.normalOffset*0.58;
      relief=detailA*0.008*archLodFade;
      roughness=clamp(pbr.roughness+detailB*0.04+select(0.0,0.08,isVacant||isWorn),0.74,0.96);
      if(leaf){
        albedo=wash*tone*(0.95+detailA*0.04);
        archNormalOffset=pbr.normalOffset*0.12;
        roughness=clamp(0.34+detailB*0.04,0.28,0.44);
        surfaceWet=-0.45;
      }
      ambientVisibility=(0.48+0.36*max(n.y,0.0))*select(0.62+0.38*smoothstep(-0.2,1.4,in.leafUV.y),aoVis,in.leafUV.y<-0.5)*pbr.ao;
      if(in.leafUV.y>0.0){
        let bay=fract(in.leafUV.x);
        let storey=floor(in.leafUV.y);
        let up=fract(in.leafUV.y);
        let door=storey<0.5&&in.leafUV.x>=0.0&&in.leafUV.x<1.0;
        let halfW=select(0.19,0.24,door);
        let low=select(select(0.30,0.40,storey<0.5),0.0,door);
        let high=select(0.74,0.76,door);
        // Each edge softened by what a pixel covers, and the whole faded to its mean tone far off.
        let wide=cityWide;
        let tall=cityTall;
        let across=1.0-smoothstep(halfW-wide,halfW+wide,abs(bay-0.5));
        let upright=smoothstep(low-tall,low+tall,up)*(1.0-smoothstep(high-tall,high+tall,up));
        let seen=1.0-smoothstep(0.22,0.7,max(wide,tall));
        let opening=across*upright;
        let cell=floor(in.leafUV.x)*17.0+storey*29.0+floor(world.x*0.11)*7.0+floor(world.z*0.11)*13.0;
        let pick=fract(sin(cell*12.9898)*43758.5453);
        // A shutter closed over some, the room's dark behind the rest; vacant houses shutter every window; a door is planks.
        let shut=select(select(step(0.62,pick),1.0,isVacant),1.0,door);
        let louver=0.88+0.12*sin(up*75.0)*microLodFade;
        let leaf=select(vec3f(0.115,0.150,0.105)*louver,vec3f(0.150,0.098,0.060),door||pick>0.84)*(0.8+0.3*fract(pick*7.0));
        let topDrop=mix(0.55,1.0,smoothstep(high,high-0.14,up));
        let within=mix(vec3f(0.024,0.022,0.022)*topDrop,leaf,shut);
        let frame=clamp((1.0-smoothstep(halfW+0.042,halfW+0.042+wide*2.0,abs(bay-0.5)))*smoothstep(low-0.055-tall,low-0.055+tall,up)*(1.0-smoothstep(high+0.055-tall,high+0.055+tall,up))-opening,0.0,1.0);
        // Projecting stone sill + rain drip stain directly below non-door window sills.
        let sillBar=select((1.0-smoothstep(halfW+0.05,halfW+0.05+wide*2.0,abs(bay-0.5)))*smoothstep(low-0.065-tall,low-0.065+tall,up)*(1.0-smoothstep(low-tall,low+tall,up)),0.0,door);
        let sillDrip=select((1.0-smoothstep(halfW+0.02,halfW+0.04+wide*2.0,abs(bay-0.5)))*smoothstep(low-0.28,low-0.04,up)*(1.0-smoothstep(low-0.04,low+0.01,up))*(0.45+0.55*clamp(detailA+0.5,0.0,1.0)),0.0,door);
        albedo=mix(albedo,albedo*vec3f(0.76,0.74,0.70),frame*seen*0.76);
        albedo=mix(albedo,albedo*vec3f(0.84,0.82,0.77),sillDrip*seen*0.42);
        albedo=mix(albedo,albedo*vec3f(1.06,1.04,0.99),sillBar*seen*0.55);
        albedo=mix(albedo*mix(1.0,0.86,1.0-seen),within*shadeAlbedo,opening*seen);
        roughness=mix(roughness,mix(0.32,0.72,shut),opening*seen);
        surfaceWet=max(surfaceWet,opening*seen*(1.0-shut)*0.48);
        relief=relief+sillBar*seen*0.008-opening*seen*0.012;
        ambientVisibility*=1.0-opening*seen*0.36;
        if(F.sunDir.y<0.10&&shut<0.5&&!isVacant){
          let roomSeed=fract(sin(cell*78.233+11.7)*43758.5453);
          let candleSched=landNightWindowFactor(F.sunDir.xyz,roomSeed);
          if(candleSched>0.001){
            let flicker=0.86+0.09*sin(F.camPos.w*5.4+pick*19.0)+0.05*cos(F.camPos.w*13.1-pick*29.0);
            landWindowEmission=vec3f(0.34,0.145,0.032)*(candleSched*flicker*opening*mix(0.35,1.0,seen)/max(F.post.x,1.0)*(0.55+0.45*roomSeed));
          }
        }
      }
    }
    // A building of a type says how high each point of it stands above its own floor (in.leafUV.y, from
    // cityTypeVS), and so weathers as a building does: splashed and damp at its foot, its limewash laid on in
    // patches and run with rain, its timber and stone never of one tone from end to end. A flat face stops
    // reading as the side of a block.
    let baseTintY=floor(in.kind.y)-floor(max(0.0,floor(in.kind.y))/16.0)*16.0;
    if(in.leafUV.y<-0.5&&(in.kind.x<12.5||in.kind.x>=18.5)&&!(in.kind.x>=18.5&&baseTintY>4.5)){
      let above=-in.leafUV.y-1.0;
      let upright=1.0-smoothstep(0.35,0.8,abs(n.y));
      let runDown=vec3f(1.0,0.11,1.0);
      let blotch=landOrientedDetail(world,n,dx,dy,0.36)*archLodFade;
      let streak=landOrientedDetail(world*runDown+vec3f(3.7,0.0,9.1),n,dx*runDown,dy*runDown,2.3)*microLodFade;
      if(in.kind.x<10.5){
        albedo*=1.0+blotch*0.22+streak*0.07;
      }else{
        let foot=(1.0-smoothstep(0.0,0.68+0.52*(blotch+0.5)+0.24*detailA,above))*upright*archLodFade;
        let creviceMoss=(1.0-smoothstep(0.0,0.34+0.18*detailA,above))*upright*archLodFade*clamp(0.45+0.55*detailB,0.0,1.0);
        let wet=foot*(0.58+0.42*clamp(0.5+streak,0.0,1.0));
        albedo=mix(albedo,albedo*vec3f(0.52,0.51,0.46)+vec3f(0.009,0.014,0.005),wet*0.68);
        albedo=mix(albedo,vec3f(0.085,0.112,0.056),creviceMoss*0.24);
        roughness=mix(roughness,0.94,wet*0.55);
        ambientVisibility*=1.0-foot*0.32;
        if(in.kind.x>=18.5){
          // Break up wide limewashed party walls with broad aged-plaster mottling, rain-streak runoff, and storey-band eave shade.
          let eaveCycle=fract(above/2.9);
          let eaveDrop=smoothstep(0.76,0.98,eaveCycle)*smoothstep(2.2,3.4,above)*upright*archLodFade;
          albedo*=1.0+blotch*0.21;
          albedo=mix(albedo,albedo*vec3f(0.72,0.70,0.64),clamp(streak-0.02,0.0,1.0)*upright*0.72);
          albedo*=1.0-eaveDrop*0.13;
          ambientVisibility*=1.0-eaveDrop*0.18;
        }else{
          albedo*=1.0+blotch*0.15;
          albedo=mix(albedo,albedo*vec3f(0.78,0.76,0.70),clamp(streak-0.05,0.0,1.0)*upright*0.48);
        }
      }
    }
    n=normalize(n+archNormalOffset);
  }
`;

const TERRAIN_TOWN_WAYS_BLOCK = /* wgsl */ `
  // A town's ways, cobbled waterfront aprons & analytical building-footprint contact AO (R=SDF, G=paving, B=wall AO).
  if(townWindow.z>0.0){
    let townUV=(world.xz-townWindow.xy)/townWindow.z+.5;
    if(all(townUV>vec2f(0.0))&&all(townUV<vec2f(1.0))){
      let way=textureSampleLevel(townField,landSampler,townUV,0.0);
      let wallAO=mix(0.40,1.0,way.b);
      if(way.r<.52){
        // Grass laps over a way's edge blade by blade.
        let fringe=gd.fine.r*.5+gd.mid.r*.55+gd.mid.a*.7+gd.big.a*.6;
        let frayed=way.r*${STREET_FIELD_RANGE_M.toFixed(1)}-${STREET_FIELD_EDGE_M.toFixed(1)}+(grain*.35+fringe*.7)*(1.0-way.g*.75);
        let soft=max(footprint,mix(.14,.03,gd.near));
        let onWay=1.0-smoothstep(-soft,soft,frayed);
        let trodden=(1.0-smoothstep(0.0,2.4,frayed))*(1.0-onWay);
        if(onWay<=0.001){
          albedo*=1.0-trodden*.2;
        }else{
          let wear=gd.big.a*1.2+grain*0.35;
          let paved=smoothstep(.52,.78,way.g);
          landOnPavedWay=onWay*paved;
          var surface=albedo;
          var surfaceRelief=relief;
          if(paved<0.999){
            let grit=gd.fine.g+gd.mid.g*.9+gd.big.g*.3;
            let earth=mix(vec3f(.27,.215,.15),source,.22)*(1.0+wear*.16+grit*1.1+gd.big.a*.5+gd.mid.a*.35);
            // A country road's two wheel tracks run a pace either side of its middle. Keep ruts tightly bound to
            // way.g ~= 0.5 and strictly inside the carriageway so bilinear interpolation at cobbled edges never
            // triggers fake wheel-rut halos and narrow trodden earth lanes stay clean.
            let rutted=(1.0-smoothstep(.06,.14,abs(way.g-.5)))*smoothstep(.15,.55,-frayed);
            let rutBroken=clamp(1.0+(gd.mid.a*1.4+gd.big.a*.9)*2.0,.3,1.25);
            let rutD=(frayed+.85)/.38;
            let ruts=rutted*exp(-(rutD*rutD))*(1.0-smoothstep(.06,.5,footprint))*mix(1.0,rutBroken,gd.near);
            surface=earth*(1.0-ruts*.26);
            surfaceRelief=wear*.03-ruts*.05+gd.fine.g*.0035+gd.mid.g*.012;
            // Between the tracks of a country road, grass the wheels never reach.
            surface=mix(surface,albedo,rutted*smoothstep(1.55,2.1,-frayed+fringe*1.4)*gd.near*.9);
          }
          if(paved>0.0){
            // Setts, stone by stone, a foot across. Where a pixel is too coarse to hold them, stones two
            // and a half times the size stand in, turned so the two lattices never line up; the two are
            // never laid over each other. A pixel on a street seen along its length is far longer than
            // it is wide, so a size is read twice along that length and fades by the pixel's narrow
            // side: the stones stay sharp down the street and never shimmer. Their relief, which also
            // feeds the highlight, fades by the long side.
            let lx=length(dx.xz);let ly=length(dy.xz);
            let majorXZ=select(dy.xz,dx.xz,lx>=ly);
            let roadFoot=max(min(lx,ly),max(lx,ly)*0.28);
            let anisoFoot=max(lx,ly);
            let streetGrazing=smoothstep(0.04,0.18,max(n.y,0.0));
            let stoneFineFade=(1.0-smoothstep(0.042,0.115,roadFoot))*streetGrazing;
            let stoneMidFade=(1.0-smoothstep(0.095,0.260,roadFoot))*streetGrazing;
            let stoneBumpFade=(1.0-smoothstep(0.018,0.055,anisoFoot))*streetGrazing;
            let midWeight=stoneMidFade*(1.0-stoneFineFade);
            var stonesFine=vec2f(0.0,1.0);
            var pomMortarAO=1.0;
            if(stoneFineFade>0.0){
              let camDistC=distance(world,F.camPos.xyz);
              let cobPomFade=stoneFineFade*(1.0-smoothstep(14.0,28.0,camDistC))*streetGrazing;
              var settPos=world.xz;
              if(cobPomFade>0.02){
                let vCob=normalize(F.camPos.xyz-world);
                let vTanXZ=clamp(vCob.xz/max(vCob.y,0.36),vec2f(-1.8),vec2f(1.8));
                settPos=world.xz+landSettsPOMOffset(world.xz,vTanXZ,0.032*cobPomFade);
              }
              if(roadFoot<0.048){
                stonesFine=0.5*(landSetts((settPos-majorXZ*0.25)*3.4)+landSetts((settPos+majorXZ*0.25)*3.4));
              }else{
                stonesFine=landSetts(settPos*3.4);
              }
              pomMortarAO=mix(1.0,smoothstep(0.08,0.82,stonesFine.y),0.38*cobPomFade);
            }
            var stonesMid=vec2f(0.0,1.0);
            if(midWeight>0.0){
              let qMid=vec2f(world.x*0.8-world.z*0.6,world.x*0.6+world.z*0.8)*1.35+vec2f(17.3,41.7);
              stonesMid=landSetts(qMid);
            }
            let toneMix=stonesFine.x*0.22*stoneFineFade+stonesMid.x*0.18*midWeight;
            let mortarMix=(1.0-stonesFine.y)*0.48*stoneFineFade+(1.0-stonesMid.y)*0.34*midWeight;
            let macroTone=wear*.12+gd.big.a*.28+gd.mid.a*.24+gd.mid.b*.22+gd.fine.a*.32*stoneFineFade;
            let setts=vec3f(.236,.214,.189)*(1.0+macroTone+toneMix)*(1.0-mortarMix);
            var settsCol=setts*pomMortarAO;
            var bumpVal=(stonesFine.y-.6)*.024*stoneBumpFade+(stonesMid.y-.6)*.02*midWeight*(1.0-stoneBumpFade)+gd.mid.b*.012;
            // Raised dressed granite street curbs & shallow drainage gutters along cobbled urban streets.
            let curbStreet=smoothstep(0.68,0.88,way.g)*streetGrazing;
            let curbFade=(1.0-smoothstep(0.06,0.24,roadFoot))*curbStreet;
            if(curbFade>0.01){
              let curbBand=smoothstep(-0.36,-0.25,frayed)*(1.0-smoothstep(-0.02,0.09,frayed))*curbFade;
              let gutterBand=smoothstep(-0.68,-0.48,frayed)*(1.0-smoothstep(-0.42,-0.28,frayed))*curbFade;
              let curbJointCoord=fract((world.x*0.83+world.z*0.56)*1.18);
              let curbJoint=1.0-smoothstep(0.02,0.065,min(curbJointCoord,1.0-curbJointCoord));
              let curbBlockTone=(fract(sin(floor((world.x*0.83+world.z*0.56)*1.18)*91.7)*43758.5)-0.5)*0.12;
              let curbStone=vec3f(0.325,0.305,0.275)*(1.0+curbBlockTone+macroTone*0.45)*(1.0-curbJoint*0.42);
              let kerbDropShadow=smoothstep(-0.36,-0.29,frayed)*(1.0-smoothstep(-0.29,-0.22,frayed))*curbFade;
              settsCol=mix(settsCol,curbStone,curbBand*0.92);
              settsCol*=1.0-gutterBand*0.18-kerbDropShadow*0.24;
              bumpVal=mix(bumpVal,0.036*(1.0-curbJoint*0.65),curbBand)-gutterBand*0.018;
              ambientVisibility*=1.0-gutterBand*0.22-kerbDropShadow*0.25;
            }
            surface=mix(surface,settsCol,paved);
            surfaceRelief=mix(surfaceRelief,bumpVal,paved);
          }
          albedo=mix(albedo*(1.0-trodden*.2),surface,onWay);
          relief=mix(relief,surfaceRelief,onWay);
          roughness=mix(roughness,mix(.93,.82,paved),onWay);
          canopyBackscatter*=1.0-onWay;
        }
      }
      // Analytical building-footprint & quay-wall contact occlusion grounds every facade/tower cleanly onto plazas & cobbles.
      if(way.b<0.995){
        ambientVisibility*=wallAO;
        albedo*=mix(0.76,1.0,wallAO);
      }
    }
  }
`;

const TERRAIN_CITY_DMG_BLOCK = /* wgsl */ `
  if(structDmg>0.005){
    let dmgW=clamp(structDmg,0.0,1.0);
    let spallDetail=landOrientedDetail(world+vec3f(5.7,2.3,9.1),n,dx,dy,3.2);
    let fissure=landOrientedJoint(world+vec3f(11.3,4.7,6.9),n,dx,dy);
    // A kind is the whole number: its fraction carries the building's turn, or a window's own coordinate.
    let isAperture=in.kind.x>=13.5&&in.kind.x<14.5;
    let isThatch=in.kind.x>=14.5&&in.kind.x<15.5;
    let isCastIron=in.kind.x>=17.5&&in.kind.x<18.5;
    let isStoneRubble=in.kind.x>=10.5&&in.kind.x<16.5&&!isAperture&&!isThatch;
    if(isAperture){
      let sootVoid=vec3f(0.024,0.020,0.018);
      albedo=mix(albedo,sootVoid,clamp(dmgW*0.58+fissure*0.25,0.0,0.78));
      surfaceWet*=(1.0-dmgW*0.85);
      ambientVisibility*=mix(1.0,0.55,dmgW);
      roughness=max(roughness,0.93);
    }else if(isCastIron){
      let gougeSteel=vec3f(0.085,0.090,0.098)*clamp(0.5+spallDetail*0.8,0.2,1.2);
      let powderSoot=vec3f(0.014,0.013,0.012);
      albedo=mix(mix(albedo,gougeSteel,clamp(dmgW*0.28+max(0.0,spallDetail)*0.22,0.0,0.45)),powderSoot,clamp(fissure*0.52+dmgW*0.30,0.0,0.65));
      relief+=(spallDetail*0.018-fissure*0.022)*dmgW*detailFade;
      roughness=clamp(roughness+dmgW*0.18,0.32,0.76);
    }else if(isStoneRubble){
      let gritDetail=landOrientedDetail(world+vec3f(14.1,8.7,3.9),n,dx,dy,8.5);
      let shadeKeep=clamp(in.kind.y,0.38,1.0);
      let exposedCore=select(vec3f(0.45,0.40,0.33),vec3f(0.40,0.25,0.16),in.kind.x>=11.5&&in.kind.x<13.5)*shadeKeep*(0.94+0.14*gritDetail);
      let spallPatch=clamp(dmgW*0.48+spallDetail*0.32,0.0,0.68);
      let spalledAlbedo=mix(albedo,exposedCore,spallPatch);
      let creviceSoot=vec3f(0.085,0.074,0.064);
      let sootMix=clamp(fissure*0.58+max(0.0,-spallDetail)*0.24+dmgW*0.18,0.0,0.62);
      albedo=mix(spalledAlbedo,creviceSoot,sootMix*dmgW);
      let blockFacet=0.35*spallDetail+0.20*gritDetail-0.55*fissure;
      relief+=blockFacet*0.028*dmgW*detailFade;
      ambientVisibility*=mix(1.0,0.62+0.38*clamp(1.0-fissure*0.65+spallDetail*0.20,0.0,1.0),dmgW*0.75);
      roughness=max(roughness,0.93);
    }else{
      let splinterNoise=landOrientedDetail(world+vec3f(3.3,7.9,12.1),n,dx,dy,5.5);
      let rawWood=select(vec3f(0.14,0.105,0.080),vec3f(0.28,0.18,0.095),in.kind.x>=9.5);
      let sootTint=vec3f(0.065,0.056,0.048);
      let dmgAlbedo=mix(albedo,rawWood,clamp(dmgW*0.45+splinterNoise*0.25,0.0,0.65));
      albedo=mix(dmgAlbedo,sootTint,clamp((fissure*0.48+dmgW*0.25-splinterNoise*0.18)*dmgW,0.0,0.58));
      relief+=(splinterNoise*0.024-fissure*0.020)*dmgW*detailFade;
      roughness=max(roughness,0.93);
    }
  }
`;

// Terrain-only surface shader (landContinuum & submerged): zero architectural material branches or bindings,
// zero structDmg, zero unused building derivatives — eliminates Metal register spilling on land fragments.
export const TERRAIN_LAND = TERRAIN_FINISH_ONLY + /* wgsl */ `
@group(0) @binding(7) var landAlbedo:texture_2d<f32>;
@group(0) @binding(8) var landSampler:sampler;
@group(0) @binding(9) var vegetationMask:texture_2d<f32>;
struct NearLand {domain:vec4f,grid:vec4f};
@group(0) @binding(12) var<uniform> nearTerrain:NearLand;
@group(0) @binding(13) var nearAlbedo:texture_2d<f32>;
@group(0) @binding(14) var townField:texture_2d<f32>;
@group(0) @binding(15) var<uniform> townWindow:vec4f;
` + ssrBindingsWGSL(0, 27, 28, 'sampC') + TERRAIN_FILTERING + TERRAIN_NEAR_MATERIAL + GROUND_DETAIL_RENDER + GEOLOGY_UNPACK_WGSL + /* wgsl */ `
struct CoastalRockPBR { albedo:vec3f, normalOff:vec3f, roughness:f32, ao:f32, relief:f32 };
fn coastalRockFallback(style:u32,world:vec3f,n:vec3f,footprint:f32)->CoastalRockPBR{
  let m=0.5+0.5*landFilteredNoise(world.xz*0.18,footprint*0.18);
  var col=mix(vec3f(0.13,0.12,0.10),vec3f(0.20,0.18,0.15),m);
  if(style==1u){col=mix(vec3f(0.065,0.072,0.084),vec3f(0.145,0.142,0.140),m);}
  else if(style==2u){col=mix(vec3f(0.11,0.10,0.095),vec3f(0.20,0.155,0.130),m);}
  else if(style==3u){col=mix(vec3f(0.042,0.046,0.052),vec3f(0.088,0.088,0.086),m);}
  else if(style==4u){col=mix(vec3f(0.46,0.45,0.41),vec3f(0.62,0.61,0.56),m);}
  else if(style==6u){col=mix(vec3f(0.135,0.064,0.040),vec3f(0.225,0.115,0.068),m);}
  return CoastalRockPBR(col,vec3f(0.0),0.78,0.92,0.0);
}
fn sampleCoastalRockPBR(style:u32,world:vec3f,n:vec3f,dx:vec3f,dy:vec3f,strikeDir:vec2f,footprint:f32)->CoastalRockPBR{return coastalRockFallback(style,world,n,footprint);}
fn landOpaque(in:LandVertex)->vec4f{return landSurface(in,LandPit(vec3f(0.0),-1.0,vec3f(0.0),0.0,1.0,1.0,0.0,1.0,0.0));}
fn landSurface(in:LandVertex,pit:LandPit)->vec4f{
  let world=in.world;
  let rawNLen=length(in.normal);
  var n=in.normal/max(rawNLen,1e-4);
  let uv=(world.xz-LAND.domain.xy)/LAND.domain.z+0.5;
  let dx=dpdx(world);let dy=dpdy(world);let nx=dpdx(n);let ny=dpdy(n);
  let footprint=max(length(dx),length(dy));
  let imageSteep=smoothstep(.12,.42,1.0-max(n.y,0.0));
  let imageBlur=max(footprint,imageSteep*4.0*LAND.domain.z/f32(textureDimensions(landAlbedo).x))/LAND.domain.z;
  var source=pow(textureSampleGrad(landAlbedo,landSampler,uv,mix(dx.xz/LAND.domain.z,vec2f(imageBlur,0.0),imageSteep),mix(dy.xz/LAND.domain.z,vec2f(0.0,imageBlur),imageSteep)).rgb,vec3f(2.2));
  let nearGround=in.kind.x>.5&&in.kind.x<1.5&&nearTerrain.domain.w>.5;
  if(nearGround){
    source=landNearColour(source,world,n,dx,dy,nx,ny,1.0-in.kind.y);
  }
  let vegetation=textureSampleLevel(vegetationMask,landSampler,uv,0.0).r;
  let grain=landFilteredNoise(world.xz*0.019,landMaterialFootprint(dx.xz,dy.xz)*0.019);
  let rocky=smoothstep(0.22,0.56,1.0-n.y+grain*0.07);
  let verticalBias=abs(n.z)-abs(n.x);
  let vertical=select(world.zy,world.xy,verticalBias>0.0);
  let materialUV=select(world.xz,vertical,rocky>.5);
  let materialSeam=smoothstep(0.0,.16,abs(rocky-.5))*select(1.0,smoothstep(0.0,.14,abs(verticalBias)),rocky>.5);
  let materialWidth=landMaterialFootprint3(dx,dy);
  var albedo=source;var relief=0.0;var roughness=0.95;
  var ambientVisibility=0.42+0.35*max(n.y,0.0);
  var surfaceWet=0.0;var mirrorSpread=0.0;
  var canopyBackscatter=0.0;
  var landOnPavedWay=0.0;
  var landScreeW=0.0;
  var coastRockNormalOff=vec3f(0.0);
  var gd=GroundDetail(0.0,0.0,vec4f(0.0),vec4f(0.0),vec4f(0.0));
  {
` + TERRAIN_LAND_MATERIAL_BLOCK + /* wgsl */ `
  }
` + TERRAIN_TOWN_WAYS_BLOCK + /* wgsl */ `
  if(pit.cover>=0.0){
    let bare=max(pit.sand,1.0-smoothstep(-.12,-.04,(albedo.g-max(albedo.r,albedo.b))/max(max(albedo.r,max(albedo.g,albedo.b)),.02)));
    albedo=mix(albedo,mix(mix(pit.soil,albedo*pit.damp,bare),vec3f(.022,.036,.04),pit.pool),pit.cover);
    relief=mix(relief,pit.relief*(1.0-.6*bare),pit.cover);
    roughness=mix(roughness,mix(.97,.05,pit.pool),pit.cover);
    canopyBackscatter*=1.0-pit.cover;
    surfaceWet=mix(surfaceWet,pit.pool*.96,pit.cover);
    n=pit.normal;
  }
  ambientVisibility*=pit.sky;
  let macroN=n;
  let reliefX=dpdx(relief);let reliefY=dpdy(relief);
  n=landFilteredBump(n,dx,dy,reliefX,reliefY);
  if(dot(coastRockNormalOff,coastRockNormalOff)>1e-6){
    n=normalize(n+coastRockNormalOff);
  }
  let turnX=dpdx(n);let turnY=dpdy(n);
  landNormalSpread=min(mirrorSpread+.5*(dot(turnX,turnX)+dot(turnY,turnY)),.18);
  let tideEnd=tideState();
  let ebbEnd=select(tideEnd.x,mix(tideEnd.x,max(tideEnd.z,0.35),clamp(-tideEnd.y/0.35,0.0,0.92)),tideEnd.y<-0.01);
  let tidePulse=0.72+0.28*sin(F.camPos.w*0.75+world.x*0.03+world.z*0.02);
  let shoreWet=(1.0-smoothstep(min(tideEnd.x,ebbEnd)+0.18,max(tideEnd.x+1.95,ebbEnd+0.55),world.y))*tidePulse*0.62;
  albedo*=(1.0-shoreWet*0.32);
  roughness=mix(roughness,min(roughness,0.16),shoreWet*0.78);
  // Evaluate snow/rain cover on smooth macroN (never torn into streaks by micro rock bump!), then gently blend normals under snow.
  let rained=rainWetSurface(albedo,roughness,macroN,world,footprint,mix(mix(0.85,0.35,rocky),0.4,landOnPavedWay),pit.sky,1.0+0.5*landOnPavedWay,clamp(max(shoreWet,surfaceWet),0.0,0.96));
  albedo=rained.albedo;roughness=rained.roughness;
  n=normalize(mix(n,rained.normal,clamp(rained.snow*0.85+rained.pool*0.90,0.0,1.0)));
  let wet=min(rained.wet,0.96);
  landWetSSR=vec4f(0.0);
  if(wet>0.14&&roughness<0.44&&distance(world,F.camPos.xyz)<95.0){
    let ssrV=normalize(F.camPos.xyz-world);
    let ssrR=reflect(-ssrV,n);
    landWetSSR=ssrTrace(world,n,ssrV,ssrR,max(roughness,0.03),in.pos.xy,75.0);
  }
  let nDotL=dot(n,F.sunDir.xyz);
  var sunReach=pit.sun;
  let beyondShadowMap=(1.0-landShadowCoverage(world))*smoothstep(60.0,120.0,distance(world,F.camPos.xyz));
  if(F.sunDir.y>0.02&&beyondShadowMap>0.0){
    let sunStep=F.sunDir.xz*(14.0/max(F.sunDir.y,0.28))/LAND.domain.z;
    let vegSun=textureSampleLevel(vegetationMask,landSampler,clamp(uv+sunStep,vec2f(0.0),vec2f(1.0)),0.0).r;
    let farCanopyShadow=smoothstep(0.18,0.62,vegSun)*(1.0-smoothstep(0.55,0.92,vegetation)*0.55);
    sunReach*=1.0-farCanopyShadow*0.48*beyondShadowMap;
  }
  let diffuse=(max(nDotL,0.0)+max(-nDotL,0.0)*canopyBackscatter)*sunReach;
  // Project shadow bias along smooth macroN so micro rock bump never flips shadow facing into coastal self-shadow streaks!
  return landFinishShadowed(world,n,albedo,diffuse,ambientVisibility,wet,roughness,landShadowVisibility(world,macroN));
}
` + LAND_CRATER_PIT;

// Injects Nano Banana 3 2K Coastal Bedrock PBR (texture_2d_array<f32> at group 0 binding 10, reusing groundDetailSampler
// at binding 17) strictly into the main above-water TERRAIN_LAND pipeline (16/16 sampled textures; submerged capture
// omits it to stay at 14+2 = 16/16 TBDR ceiling!). Uses whitespace-insensitive regexes so build.mjs minification works.
export function withCoastalRockLand(source) {
  const bindingAnchor = /@group\(0\)\s*@binding\(9\)\s*var\s+vegetationMask\s*:\s*texture_2d<f32>\s*;/;
  const fnAnchor = /fn\s+sampleCoastalRockPBR\([^)]*\)\s*->\s*CoastalRockPBR\s*\{\s*return\s+coastalRockFallback\([^)]*\)\s*;\s*\}/;
  if (!bindingAnchor.test(source) || !fnAnchor.test(source)) {
    throw Error('withCoastalRockLand anchor missing from TERRAIN_LAND');
  }
  const rockImpl = /* wgsl */ `
fn coastalRockHeight(rawA:f32)->f32{
  // coastal-rock-detail.webp encodes cavity/height in [0.38..1.00]; remap to full [0..1] depth range for crisp POM & overhang shading.
  return clamp((rawA-0.38)*1.6129,0.0,1.0);
}
fn coastalRockPOM(uv0:vec2f,oddL:i32,dux:vec2f,duy:vec2f,vTan:vec2f,vN:f32,depthScale:f32)->vec3f{
  if(depthScale<=0.001){return vec3f(uv0,0.5);}
  let invSteps=1.0/6.0;
  let stepUV=(vTan/max(abs(vN),0.38))*(depthScale*invSteps);
  var curUV=uv0;
  var curLayer=1.0;
  var h=coastalRockHeight(textureSampleGrad(coastalRockTex,groundDetailSampler,curUV,oddL,dux,duy).a);
  for(var s=0;s<6;s++){
    if(h>=curLayer){break;}
    curUV-=stepUV;
    curLayer-=invSteps;
    h=coastalRockHeight(textureSampleGrad(coastalRockTex,groundDetailSampler,curUV,oddL,dux,duy).a);
  }
  let prevUV=curUV+stepUV;
  let prevH=coastalRockHeight(textureSampleGrad(coastalRockTex,groundDetailSampler,prevUV,oddL,dux,duy).a);
  let afterD=h-curLayer;
  let beforeD=prevH-(curLayer+invSteps);
  let t=clamp(afterD/max(afterD-beforeD,1e-4),0.0,1.0);
  let hitUV=mix(curUV,prevUV,t);
  let hitH=mix(h,prevH,t);
  return vec3f(hitUV,hitH);
}
fn coastalRockTri(topEvenL:i32,topOddL:i32,sideEvenL:i32,sideOddL:i32,world:vec3f,n:vec3f,dx:vec3f,dy:vec3f,strikeDir:vec2f,aniso:vec2f,uvWarp:vec2f,topScale:f32,sideScale:f32,rotC:f32,rotS:f32,wantN:bool,pomScale:f32)->CoastalRockPBR{
  let wRaw=pow(abs(n)+vec3f(1e-4),vec3f(5.0));
  let w=wRaw/(wRaw.x+wRaw.y+wRaw.z);
  let sDir=vec2f(strikeDir.x*rotC-strikeDir.y*rotS,strikeDir.x*rotS+strikeDir.y*rotC);
  let pDir=vec2f(-sDir.y,sDir.x);
  let viewDir=normalize(F.camPos.xyz-world);
  // Blend zenith sky (+Y) with solar direction so overhanging rock ledges cast real dark undersides & bright upward lips even in cliff shadow.
  let rockKey=normalize(vec3f(F.sunDir.x*0.42,max(F.sunDir.y,0.0)*0.42+0.88,F.sunDir.z*0.42));
  let doPOM=wantN&&pomScale>0.001;
  // Align top-down coastal ledges along dipping geological strike + organic domain warp (never ruler-straight!)
  let uSt=dot(world.xz,sDir);
  let uDp=dot(world.xz,pDir)*0.78+world.y*0.62;
  let uvY0=(vec2f(uSt,uDp)+uvWarp)*aniso*topScale;
  let duxY=vec2f(dot(dx.xz,sDir),dot(dx.xz,pDir)*0.78+dx.y*0.62)*aniso*topScale;
  let duyY=vec2f(dot(dy.xz,sDir),dot(dy.xz,pDir)*0.78+dy.y*0.62)*aniso*topScale;
  let uvX0=(vec2f(world.z*rotC-world.y*rotS,world.z*rotS+world.y*rotC)+uvWarp*0.65)*sideScale;
  let duxX=vec2f(dx.z*rotC-dx.y*rotS,dx.z*rotS+dx.y*rotC)*sideScale;
  let duyX=vec2f(dy.z*rotC-dy.y*rotS,dy.z*rotS+dy.y*rotC)*sideScale;
  let uvZ0=(vec2f(world.x*rotC-world.y*rotS,world.x*rotS+world.y*rotC)+uvWarp*0.65)*sideScale;
  let duxZ=vec2f(dx.x*rotC-dx.y*rotS,dx.x*rotS+dx.y*rotC)*sideScale;
  let duyZ=vec2f(dy.x*rotC-dy.y*rotS,dy.x*rotS+dy.y*rotC)*sideScale;
  var albSum=vec3f(0.0);var rghSum=0.0;var nOff=vec3f(0.0);var aoSum=0.0;var relSum=0.0;
  if(w.y>0.02){
    let vTanY=vec2f(dot(viewDir.xz,sDir),dot(viewDir.xz,pDir))*aniso;
    let pomY=select(vec3f(uvY0,0.5),coastalRockPOM(uvY0,topOddL,duxY,duyY,vTanY,viewDir.y,pomScale),doPOM);
    let uvY=pomY.xy;
    let aY=textureSampleGrad(coastalRockTex,groundDetailSampler,uvY,topEvenL,duxY,duyY);
    var colY=pow(max(aY.rgb,vec3f(0.005)),vec3f(2.2));
    rghSum+=aY.a*w.y;
    if(wantN){
      let dY=textureSampleGrad(coastalRockTex,groundDetailSampler,uvY,topOddL,duxY,duyY);
      let tn=dY.rgb*2.0-1.0;
      let hY=coastalRockHeight(dY.a);
      var occY=smoothstep(0.36,0.96,dY.a);
      if(doPOM){
        let lTanY=vec2f(dot(rockKey.xz,sDir),dot(rockKey.xz,pDir))*aniso;
        let hUpY=coastalRockHeight(textureSampleGrad(coastalRockTex,groundDetailSampler,uvY+lTanY*(pomScale*0.52),topOddL,duxY,duyY).a);
        let ovh=clamp((hUpY-hY)*2.1,0.0,0.62);
        let rim=clamp((hY-hUpY)*1.1,0.0,0.34);
        occY*=1.0-ovh;
        colY*=1.0+rim*0.42-ovh*0.38;
      }
      nOff+=(vec3f(sDir.x,0.0,sDir.y)*tn.x-vec3f(pDir.x,0.0,pDir.y)*tn.y)*w.y;
      aoSum+=occY*w.y;
      relSum+=(hY-0.5)*0.34*w.y;
    }else{aoSum+=w.y;}
    albSum+=colY*w.y;
  }
  if(w.x>0.02){
    let vTanX=vec2f(viewDir.z*rotC-viewDir.y*rotS,viewDir.z*rotS+viewDir.y*rotC);
    let pomX=select(vec3f(uvX0,0.5),coastalRockPOM(uvX0,sideOddL,duxX,duyX,vTanX,viewDir.x,pomScale*0.92),doPOM);
    let uvX=pomX.xy;
    let aX=textureSampleGrad(coastalRockTex,groundDetailSampler,uvX,sideEvenL,duxX,duyX);
    var colX=pow(max(aX.rgb,vec3f(0.005)),vec3f(2.2));
    rghSum+=aX.a*w.x;
    if(wantN){
      let dX=textureSampleGrad(coastalRockTex,groundDetailSampler,uvX,sideOddL,duxX,duyX);
      let tn=dX.rgb*2.0-1.0;
      let hX=coastalRockHeight(dX.a);
      var occX=smoothstep(0.36,0.96,dX.a);
      if(doPOM){
        let lTanX=vec2f(rockKey.z*rotC-rockKey.y*rotS,rockKey.z*rotS+rockKey.y*rotC);
        let hUpX=coastalRockHeight(textureSampleGrad(coastalRockTex,groundDetailSampler,uvX+lTanX*(pomScale*0.58),sideOddL,duxX,duyX).a);
        let ovh=clamp((hUpX-hX)*2.35,0.0,0.68);
        let rim=clamp((hX-hUpX)*1.25,0.0,0.40);
        occX*=1.0-ovh;
        colX*=1.0+rim*0.52-ovh*0.44;
      }
      nOff+=(vec3f(0.0,-rotS,rotC)*tn.x-vec3f(0.0,rotC,rotS)*tn.y)*w.x;
      aoSum+=occX*w.x;
      relSum+=(hX-0.5)*0.42*w.x;
    }else{aoSum+=w.x;}
    albSum+=colX*w.x;
  }
  if(w.z>0.02){
    let vTanZ=vec2f(viewDir.x*rotC-viewDir.y*rotS,viewDir.x*rotS+viewDir.y*rotC);
    let pomZ=select(vec3f(uvZ0,0.5),coastalRockPOM(uvZ0,sideOddL,duxZ,duyZ,vTanZ,viewDir.z,pomScale*0.92),doPOM);
    let uvZ=pomZ.xy;
    let aZ=textureSampleGrad(coastalRockTex,groundDetailSampler,uvZ,sideEvenL,duxZ,duyZ);
    var colZ=pow(max(aZ.rgb,vec3f(0.005)),vec3f(2.2));
    rghSum+=aZ.a*w.z;
    if(wantN){
      let dZ=textureSampleGrad(coastalRockTex,groundDetailSampler,uvZ,sideOddL,duxZ,duyZ);
      let tn=dZ.rgb*2.0-1.0;
      let hZ=coastalRockHeight(dZ.a);
      var occZ=smoothstep(0.36,0.96,dZ.a);
      if(doPOM){
        let lTanZ=vec2f(rockKey.x*rotC-rockKey.y*rotS,rockKey.x*rotS+rockKey.y*rotC);
        let hUpZ=coastalRockHeight(textureSampleGrad(coastalRockTex,groundDetailSampler,uvZ+lTanZ*(pomScale*0.58),sideOddL,duxZ,duyZ).a);
        let ovh=clamp((hUpZ-hZ)*2.35,0.0,0.68);
        let rim=clamp((hZ-hUpZ)*1.25,0.0,0.40);
        occZ*=1.0-ovh;
        colZ*=1.0+rim*0.52-ovh*0.44;
      }
      nOff+=(vec3f(rotC,-rotS,0.0)*tn.x-vec3f(rotS,rotC,0.0)*tn.y)*w.z;
      aoSum+=occZ*w.z;
      relSum+=(hZ-0.5)*0.42*w.z;
    }else{aoSum+=w.z;}
    albSum+=colZ*w.z;
  }
  return CoastalRockPBR(albSum,nOff,rghSum,aoSum,relSum);
}
fn sampleCoastalRockPBR(style:u32,world:vec3f,n:vec3f,dx:vec3f,dy:vec3f,strikeDir:vec2f,footprint:f32)->CoastalRockPBR{
  var topEvenL=2;
  var sideEvenL=2;
  var tint=vec3f(0.90,0.88,0.80);
  // Tile 0 (striated_gneiss) has organic foliation running ~38 deg diagonally across the tile;
  // pre-rotating by -38 deg (c=0.788, s=-0.616) aligns the ragged photographic rock fabric along strikeDir!
  var baseC=1.0;var baseS=0.0;
  var aniso=vec2f(1.0,1.0);
  if(style==1u){topEvenL=0;sideEvenL=0;tint=vec3f(0.88,0.92,0.98);baseC=0.788;baseS=-0.616;aniso=vec2f(0.76,1.12);}
  else if(style==2u){topEvenL=2;sideEvenL=2;tint=vec3f(0.86,0.82,0.80);aniso=vec2f(0.92,1.04);}
  else if(style==3u){
    // Volcanic basalt & andesite sea cliffs (Saba, Madeira, Azores, Canaries): dark hexagonal basalt on horizontal
    // ledges (topEvenL=6) and craggy dark fractured rock (sideEvenL=0, rotated +25 deg) on vertical cliff walls —
    // never salmon granite and never orthogonal grid lines!
    topEvenL=6;sideEvenL=0;tint=mix(vec3f(0.92,0.94,0.97),vec3f(1.04,1.06,1.08),smoothstep(0.42,0.78,abs(n.y)));
    baseC=0.9063;baseS=0.4226;aniso=vec2f(0.92,1.08);
  }
  else if(style==4u){topEvenL=4;sideEvenL=4;tint=vec3f(1.00,0.99,0.95);}
  else if(style==6u){topEvenL=2;sideEvenL=2;tint=vec3f(0.96,0.68,0.50);aniso=vec2f(0.84,1.10);}
  let topOddL=topEvenL+1;
  let sideOddL=sideEvenL+1;
  let nFade=1.0-smoothstep(0.24,1.85,footprint);
  let wantN=nFade>0.02;
  let camD=distance(world,F.camPos.xyz);
  let pomScale=(1.0-smoothstep(48.0,120.0,camD))*nFade*0.105;

  // Procedural geological strike-dip domain warp: bends & meanders the stone fabric organically without straightening it!
  let sDir0=strikeDir;
  let pDir0=vec2f(-sDir0.y,sDir0.x);
  let uS=dot(world.xz,sDir0);
  let uD=dot(world.xz,pDir0)*0.74+world.y*0.67;
  let warpMac=vec2f(
    landFilteredNoise(vec2f(uS*0.035,uD*0.042),footprint*0.042),
    landFilteredNoise(vec2f(uS*0.042+11.3,uD*0.035-7.1),footprint*0.042)
  )*2.45;
  let warpMes=vec2f(
    landFilteredNoise(vec2f(uS*0.12-4.7,uD*0.15+9.2),footprint*0.15),
    landFilteredNoise(vec2f(uS*0.15+6.1,uD*0.12-3.4),footprint*0.15)
  )*0.68;
  let geoCoord=vec2f(uS,uD)+warpMac*1.55+warpMes*1.45;
  let uvWarp=warpMac*0.58+warpMes*0.65;

  // Dual-scale strike-coherent sampling with larger geological scale on vertical cliff walls (6.4 m & 15.8 m)
  // so 30 m sea cliffs display heroic strata/fractures instead of miniature repeating tiles!
  // On volcanic basalt walls (style 3), cross Pass A & B at a wide non-orthogonal angle (-52 deg) with incommensurate
  // wall scales (6.8 m & 17.4 m) so sheer cliffs read as organic fractured crags with zero repeating grid.
  let cOff=select(0.9816,0.6157,style==3u);let sOff=select(0.1908,-0.7880,style==3u);
  let bC=baseC*cOff-baseS*sOff;let bS=baseC*sOff+baseS*cOff;
  let sideScaleA=select(1.0/6.4,1.0/6.8,style==3u);
  let sideScaleB=select(1.0/15.8,1.0/17.4,style==3u);
  let a=coastalRockTri(topEvenL,topOddL,sideEvenL,sideOddL,world,n,dx,dy,strikeDir,aniso,uvWarp,1.0/3.8,sideScaleA,baseC,baseS,wantN,pomScale);
  let b=coastalRockTri(topEvenL,topOddL,sideEvenL,sideOddL,world+vec3f(17.3,5.1,-11.9),n,dx,dy,strikeDir,aniso,uvWarp*1.35,1.0/9.6,sideScaleB,bC,bS,wantN,0.0);
  let mMix=smoothstep(0.22,0.78,0.5+0.5*landFilteredNoise(vec2f(geoCoord.x*0.038,geoCoord.y*0.095)+vec2f(3.7,-8.1),footprint*0.095));
  var alb=mix(a.albedo,b.albedo,mMix*0.44)*tint;
  var rgh=clamp(mix(a.roughness,b.roughness,mMix*0.44),0.44,0.96);
  var ao=clamp(mix(a.ao,b.ao,mMix*0.38),0.14,1.0);
  var nOff=mix(a.normalOff,b.normalOff,mMix*0.38)*(1.42*nFade);
  var rockRel=mix(a.relief,b.relief,mMix*0.42)*nFade;

  // Combine procedural macro-geological lithology beds & irregular mineral lenses WITH the photographic stone texture!
  // Zero sin() corduroy stripes — purely ragged, strike-elongated warped geological noise!
  let bedA=landFilteredNoise(vec2f(geoCoord.x*0.048,geoCoord.y*0.21),footprint*0.21);
  let bedB=landFilteredNoise(vec2f(geoCoord.x*0.13+5.7,geoCoord.y*0.46-3.1),footprint*0.46);
  let bedField=bedA*0.62+bedB*0.38;
  if(style==1u){
    // Pemaquid Point Maine / Scottish Lewisian gneiss: ragged dark schist troughs, slate ribs, & meandering salmon pegmatite
    let darkSchist=smoothstep(0.05,-0.52,bedField);
    let paleGneiss=smoothstep(0.18,0.68,bedField);
    let veinRaw=landFilteredNoise(vec2f(geoCoord.x*0.058+14.2,geoCoord.y*0.26-6.8),footprint*0.26)+bedB*0.42;
    let pinkPeg=smoothstep(0.32,0.74,veinRaw);
    alb=mix(alb,alb*vec3f(0.56,0.62,0.70),darkSchist*0.68);
    alb=mix(alb,alb*vec3f(1.16,1.18,1.22),paleGneiss*0.38);
    alb=mix(alb,mix(alb,vec3f(0.24,0.168,0.128),0.62),pinkPeg*0.56);
    ao*=1.0-darkSchist*0.28;
    rockRel+=(bedField*0.18-darkSchist*0.12)*nFade;
    if(wantN){
      let macroStep=(bedB*0.34+bedA*0.18)*nFade;
      nOff+=vec3f(pDir0.x,0.14,pDir0.y)*macroStep;
    }
  }else if(style==2u){
    // Acadia granite: warm feldspar vs cool grey exfoliation blocks
    alb*=mix(vec3f(0.86,0.88,0.92),vec3f(1.12,1.02,0.94),clamp(0.5+0.6*bedA,0.0,1.0));
    rockRel+=bedA*0.14*nFade;
  }else if(style==3u){
    // Volcanic basalt & andesite sea cliffs: desaturated dark charcoal-grey stone with angular fractured basalt blocks,
    // cleaved specular mineral facets, deep POM/overhang shadow cavities, and weathered volcanic ochre pockets
    // (zero orthogonal plaid grids and zero smooth Perlin zero-crossing contour loops!).
    let cliffWall=1.0-smoothstep(0.38,0.74,abs(n.y));
    let vLuma=dot(alb,vec3f(0.299,0.587,0.114));
    alb=mix(vec3f(vLuma),alb,0.34);
    let pFlow=vec2f(uS*0.92+world.y*0.39,world.y*0.92-uS*0.39)+warpMac*1.45+warpMes*0.65;
    let brecciaMac=landFilteredNoise(pFlow*0.055+vec2f(7.3,-11.8),footprint*0.065);
    let cragMed=landFilteredNoise(pFlow*0.185+vec2f(-9.4,13.7),footprint*0.20);
    // Angular Voronoi volcanic rock-block joints (straight polygonal cliff fractures, never swirling zebra ribbons!)
    let blkW=landDetailWeight(footprint*0.24)*cliffWall;
    let vBlk=landStones(pFlow*0.135);
    let blkJoint=(1.0-smoothstep(0.015,0.22,vBlk.y))*blkW;
    let ironPocket=smoothstep(0.26,0.76,landFilteredNoise(pFlow*0.072+vec2f(21.4,6.2),footprint*0.085))*cliffWall;
    let seepPatch=smoothstep(0.22,0.72,landFilteredNoise(vec2f(uS*0.085+warpMac.x*1.25,world.y*0.048+warpMac.y*1.05),footprint*0.095))*cliffWall;
    let jutFace=smoothstep(0.10,0.68,cragMed*0.55+brecciaMac*0.45+vBlk.x*0.25)*cliffWall;
    alb*=mix(vec3f(0.72,0.74,0.78),vec3f(1.26,1.24,1.20),clamp(0.5+0.48*brecciaMac+0.14*vBlk.x*blkW,0.0,1.0));
    alb=mix(alb,alb*vec3f(1.18,0.96,0.78),ironPocket*0.36);
    alb*=1.0-seepPatch*0.20;
    alb*=1.0-blkJoint*0.24;
    ao*=1.0-blkJoint*0.38;
    rgh=clamp(mix(rgh,mix(0.95,0.50,jutFace*(1.0-blkJoint)),cliffWall*0.68),0.44,0.96);
    rockRel+=(brecciaMac*0.26+cragMed*0.16+(vBlk.y-0.55)*0.24*blkW)*cliffWall*nFade;
    if(wantN){
      nOff+=(vec3f(sDir0.x,0.52,sDir0.y)*(cragMed*0.28)+vec3f(pDir0.x,-0.42,pDir0.y)*(brecciaMac*0.20))*cliffWall*nFade;
    }
  }else if(style==4u){
    // Dover white chalk cliffs: subtle horizontal geological strata variation & dark flint shadow bands
    let chalkBed=landFilteredNoise(vec2f(uS*0.025,world.y*0.24+warpMac.y*0.18),footprint*0.24);
    alb*=0.90+0.16*chalkBed;
    rockRel+=chalkBed*0.14*nFade;
  }else if(style==6u){
    // Old Red Sandstone: ragged warm terracotta vs buff sedimentary beds
    alb*=mix(vec3f(0.82,0.72,0.66),vec3f(1.14,1.06,0.96),clamp(0.5+0.65*bedField,0.0,1.0));
    rockRel+=bedField*0.16*nFade;
  }
  let nOffLen=length(nOff);
  if(nOffLen>1.35){nOff*=1.35/nOffLen;}
  return CoastalRockPBR(alb,nOff,rgh,ao,rockRel);
}`;
  return source
    .replace(bindingAnchor, (m) => `${m}\n@group(0) @binding(10) var coastalRockTex:texture_2d_array<f32>;`)
    .replace(fnAnchor, rockImpl);
}

// City-only surface shader (cityContinuum & portFractures): uses hardware texture_2d_array (archMaterialTex) instead
// of 12-20 manual storage-buffer reads per pixel, and omits all terrain/groundDetail/landNearColour/landSetts/crater code.
export const TERRAIN_CITY = TERRAIN_FINISH_ONLY + /* wgsl */ `
@group(0) @binding(8) var landSampler:sampler;
@group(0) @binding(13) var nearAlbedo:texture_2d<f32>;
` + TERRAIN_FILTERING + CITY_ORIENTED_DETAIL + ARCH_MATERIAL_TEX_SAMPLERS + ARCH_MATERIAL_PBR_FN + /* wgsl */ `
fn landOpaque(in:LandVertex)->vec4f{return landSurface(in,LandPit(vec3f(0.0),-1.0,vec3f(0.0),0.0,1.0,1.0,0.0,1.0,0.0));}
// How each of a city's materials drinks rain: thatch and limewash deep, timber, bark and unglazed tile well, cut stone and
// cobbles a little, glass not at all.
fn cityRainPorosity(kind:f32)->f32{
  if(kind>=19.5){return 0.55;}
  if(kind>=18.5){return 0.7;}
  if(kind>=17.5){return 0.0;}
  if(kind>=16.5){return 0.7;}
  if(kind>=15.5){return 0.3;}
  if(kind>=14.5){return 0.9;}
  if(kind>=13.5){return 0.05;}
  if(kind>=12.5){return 0.55;}
  if(kind>=11.5){return 0.7;}
  if(kind>=10.5){return 0.35;}
  return 0.55;
}
fn landSurface(in:LandVertex,pit:LandPit)->vec4f{return landCitySurface(in,pit,in.world,in.normal);}
fn landCitySurface(in:LandVertex,pit:LandPit,texWorld:vec3f,texRawN:vec3f)->vec4f{
  let world=in.world;
  let rawNLen=length(in.normal);
  let structDmg=clamp(rawNLen-1.0,0.0,1.5);
  var n=in.normal/max(rawNLen,1e-4);
  let texN=normalize(texRawN+vec3f(0.0,1e-6,0.0));
  let dx=dpdx(world);let dy=dpdy(world);
  let texDx=dpdx(texWorld);let texDy=dpdy(texWorld);
  let footprint=max(length(dx),length(dy));
  let detailFade=1.0-smoothstep(0.25,2.5,footprint);
  let bldgUV=clamp(vec2f(in.kind.x-20.0,in.kind.y),vec2f(0.001),vec2f(0.999));
  let bldgDx=dpdx(bldgUV);let bldgDy=dpdy(bldgUV);
  let winUV=clamp(vec2f((in.kind.x-14.02)/0.44,(in.kind.y-0.32)/0.64),vec2f(0.0),vec2f(1.0));
  let winDx=dpdx(winUV);let winDy=dpdy(winUV);
  let cityWide=max(fwidth(in.leafUV.x),1e-4);let cityTall=max(fwidth(in.leafUV.y),1e-4);
  var albedo=vec3f(0.5);var relief=0.0;var roughness=0.90;
  var ambientVisibility=0.46+0.35*max(n.y,0.0);
  var surfaceWet=0.0;var mirrorSpread=0.0;
` + TERRAIN_CITY_MATERIAL_BLOCK + TERRAIN_CITY_DMG_BLOCK + /* wgsl */ `
  ambientVisibility*=pit.sky;
  let reliefX=dpdx(relief);let reliefY=dpdy(relief);
  n=landFilteredBump(n,dx,dy,reliefX,reliefY);
  let turnX=dpdx(n);let turnY=dpdy(n);
  landNormalSpread=min(mirrorSpread+.5*(dot(turnX,turnX)+dot(turnY,turnY)),.18);
  let tideEndC=tideState();
  let ebbEndC=select(tideEndC.x,mix(tideEndC.x,max(tideEndC.z,0.35),clamp(-tideEndC.y/0.35,0.0,0.92)),tideEndC.y<-0.01);
  let tidePulse=0.74+0.26*sin(F.camPos.w*0.75+world.x*0.03+world.z*0.02);
  let shoreWet=(1.0-smoothstep(min(tideEndC.x,ebbEndC)+0.15,max(tideEndC.x+1.85,ebbEndC+0.50),world.y))*tidePulse*0.48;
  var wet=select(clamp(max(shoreWet,surfaceWet),0.0,0.96),surfaceWet-shoreWet*0.14,surfaceWet<-0.01);
  roughness=mix(roughness,min(roughness,0.18),shoreWet*0.75);
  // What the rain leaves, each material by how it drinks (metal keeps its own mark and sheds it); pavement holds it in
  // its hollows (js/wgsl/rain-surface.js).
  if(wet>=-0.01){
    albedo*=(1.0-shoreWet*0.30);
    let paving=select(0.0,1.5,in.kind.x>=15.5&&in.kind.x<16.5); // as the land's paved ways: hollows that hold water, a way trodden
    let rained=rainWetSurface(albedo,roughness,n,world,footprint,cityRainPorosity(in.kind.x),pit.sky,paving,wet);
    albedo=rained.albedo;roughness=rained.roughness;n=rained.normal;wet=min(rained.wet,0.96);
  }
  landWetSSR=vec4f(0.0);
  let nDotL=dot(n,F.sunDir.xyz);
  let diffuse=max(nDotL,0.0)*pit.sun;
  return landFinish(world,n,albedo,diffuse,ambientVisibility,wet,roughness);
}
`;
