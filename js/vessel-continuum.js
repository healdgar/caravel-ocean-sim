// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// The ships the player and her fleet sail, in the one continuum (AGENTS.md rule 3): each body baked by
// scripts/prepare-ship-continuum.mjs, each vessel one scene of one instance cut by the one select and cast by the one
// shadow program (js/continuum-scene.js). Her record is of the RIDER kind (js/wgsl/ship-kinds.js), whose pose data is
// her own posed vertices (js/vessel-pose.js: rig, recoil, parts, shard flight, colours and anchor) with her detail
// layer's lines after them and a header her continuum writes, so what is drawn is what her physics strikes. Her
// material wears her hull's own shading (js/wgsl/caravel.js vesselShade) on her clusters and lines, and lights her far
// body and splat by their own colour; once she is holed, her record carries the DAMAGED flag, the cut draws her
// clusters alone at the finest her error bound allows, and her material's mask keeps no sample of what shot and tearing
// have taken away (her own damage record, group 0 binding 15).
import { requestOnce } from './gpu-program-cache.js';
import { CONTINUUM_KIND, CONTINUUM_IMPORTANT_FLAG, CONTINUUM_DAMAGED, continuumRoom } from './continuum-format.js';
import { requestContinuumPrograms, requestContinuumView, requestContinuumCapture, continuumCaptureDraw, uploadContinuumAtlas, createContinuumScene } from './continuum-scene.js';
import { SHIP_CONTINUUM_MATERIAL, loadShipContinuum, shipContinuumTurn, uploadShipClusterClasses, createShipClusterPartition } from './ship-continuum.js';
import { SHIP_RIDER_HEADER } from './wgsl/ship-kinds.js';
import { CANVAS_OPTICS } from './wgsl/vessel.js';
import { HULL_HOLE_LIMIT, HULL_CRATER_LIMIT, NOISE_WGSL } from './wgsl/common.js';
import { vesselShadingWGSL, vesselFarPreludeWGSL } from './wgsl/caravel.js';
import { withNeuralPbrVessel } from './wgsl/neural-pbr.js';
import { VESSEL_COLOURS_MATERIAL } from './wgsl/ship-colours.js';
import { vesselVerticalScale } from './hull.js';

// Group 0: her own resources as her hull program had them (0-14), her damage record (15), the neural material bank
// (16, 17) and her assembly as she now is (18), her scars baked in. Group 1: her shadow's lighting. Group 2: the scene.
const VESSEL_CONTINUUM_ASSEMBLY = 18;
const vesselContinuumShading = [null, null, null, null, null];
const vesselContinuumPrelude = (capture, damaged = true, variant = 'full') => () => {
  const idx = capture ? 1 : damaged ? 0 : variant === 'solid' ? 3 : variant === 'canvas' ? 4 : 2;
  return (vesselContinuumShading[idx] ??= (capture ? vesselShadingWGSL(true, damaged) : withNeuralPbrVessel(vesselShadingWGSL(false, damaged, variant), { variant }))
    + `@group(0) @binding(${VESSEL_CONTINUUM_ASSEMBLY}) var<storage,read> vesselAssembly:array<f32>;\n`);
};

const vesselContinuumWGSL = (damaged = true, fnName = 'vesselContinuum', capture = false) => () => /* wgsl */`
fn vesselAir(colour:vec3f,world:vec3f)->vec3f { return continuumAir(colour,world); }
// What a corner hands her fragments. A cluster corner is a vertex of her assembly as she now is (her rest place, normal,
// material, UV and wetness) or a line vertex of her detail layer as her pose pass laid it; her colours' cloth wears the
// colours her pose pass flies. A far-body corner or her splat carries its own colour (sqrt-encoded rgb8).
fn ${fnName}Varying(s:ContinuumSurface,v:ptr<function,ContinuumVarying>) {
  let data=continuumKindData(s.record);
  let head=continuumPoses[data];
  let scale=max(continuumPoses[data+1u].xyz,vec3f(1e-4));
  var local=s.local/scale;var normalLocal=vec3f(0.0,1.0,0.0);var uv=vec2f(0.5);var wet=vec2f(0.0);var damage=s.wear;var material=0u;
  let word=select(0u,shipRiderWord(s.vertex),s.vertex!=CONTINUUM_NO_VERTEX);
  let isDetail=s.what==CONTINUUM_CLUSTER_ENTRY;
  if(isDetail&&(word&SHIP_RIDER_LINE)!=0u){
    let at=u32(head.z)+(word&0x3fffffffu)*3u;
    let r0=continuumPoses[at];let r1=continuumPoses[at+1u];let r2=continuumPoses[at+2u];
    local=r0.xyz;normalLocal=normalize(r1.xyz+vec3f(0.0,1e-6,0.0));uv=vec2f(r0.w,r1.w);
    wet=moisture[wetLookup[u32(max(r2.y,0.0))]];material=u32(max(r2.x,0.0));damage=0.0;
  }else if(isDetail){
    let o=word*9u;
    local=vec3f(vesselAssembly[o],vesselAssembly[o+1u],vesselAssembly[o+2u]);
    let n=vec3f(vesselAssembly[o+3u],vesselAssembly[o+4u],vesselAssembly[o+5u]);
    normalLocal=normalize(n+vec3f(0.0,1e-6,0.0));
    uv=vec2f(vesselAssembly[o+7u],vesselAssembly[o+8u]);
    wet=moisture[wetLookup[word]];
    material=u32(max(vesselAssembly[o+6u],0.0));
    damage=max(damage,shipDamageOf(n));
    let colours=continuumPoses[u32(head.x)+word*u32(head.y)].w;
    if(colours>0.5){material=${VESSEL_COLOURS_MATERIAL}u+u32(round(colours));}
  }
  (*v).local=local;(*v).normalLocal=normalLocal;(*v).uv=uv;(*v).wet=wet;(*v).damage=damage;(*v).material=material;
  let colourWord=select(continuumType(s.model,${SHIP_CONTINUUM_MATERIAL.splat}u),s.word,s.what==CONTINUUM_FAR_ENTRY);
  let colour=unpack4x8unorm(colourWord).rgb;
  (*v).colour=colour*colour;
}
fn vesselContinuumBoat(v:ContinuumVarying)->BoatVertex {
  var b:BoatVertex;
  b.pos=v.position;b.world=v.world;b.normal=v.normal;b.local=v.local;b.material=v.material;
  b.normalLocal=v.normalLocal;b.uv=v.uv;b.wet=v.wet;b.damage=v.damage;
  return b;
}
${capture ? `// Her far body and splat, lit by their own colour as her timber is lit. A splat faces the eye however it is wound.
// Her coarse far body already carries baked directional occlusion and backlit sail transmission in v.optics; do not
// self-shadow it against its own voxelized solidShadow map (matching trade-vessels.js tvFarShade).
fn vesselContinuumFarShade(v:ContinuumVarying,front:bool)->vec4f {
  let n=normalize(v.normal)*select(select(-1.0,1.0,front),1.0,v.coverage.x==CONTINUUM_SPLAT_ENTRY);
  let toSun=normalize(F.sunDir.xyz);
  let eye=normalize(continuumEye()-v.world);
  // The sun and sky her optical moments say reach what is seen of her: her canvas lets some through.
  let reach=continuumOpticLight(n,toSun,v.optics);
  let sunLight=sunIlluminance()*sunVis[0]*step(0.0,toSun.y);
  let lit=max(dot(n,toSun),0.0)*reach.x+reach.y;
  let skyLight=skyAtmo(normalize(vec3f(n.x*0.35,max(n.y,0.14),n.z*0.35)))*reach.z;
  let skyZen=skyAtmo(vec3f(0.0,0.25,0.0));
  let seaIrr=skyZen*0.85+sunLight*max(toSun.y,0.0)*0.28+lunarIlluminance()*sunVis[1]*max(lunarDirection().y,0.0)*0.28;
  let seaLight=(skyZen*0.45+F.waterCol.rgb*seaIrr*0.65)*reach.z;
  let f0=vec3f(0.04);
  var col=v.colour*vesselAmbient(n,skyLight,seaLight)*0.82+(v.colour/PI)*sunLight*lit+vesselSpecular(n,eye,toSun,0.86,f0)*sunLight*max(dot(n,toSun),0.0)*reach.x;
  col+=lunarSurface(n,eye,v.colour,0.86,f0,vec3f(sunVis[1]));
  if(F.screen.x< -1.0){col+=vesselShadow(v.world,n);}
  return vec4f(continuumAir(col,v.world),1.0);
}
` : ''}// Cluster shading (main view splits lists 2..3 into viewFar so damaged clusters never carry far-body register weight;
// underwater capture keeps far-body fallback in one pass).
fn ${fnName}Shade(v:ContinuumVarying,front:bool)->vec4f {
  let near=vesselShade(vesselContinuumBoat(v),front);
  ${capture ? 'if(v.coverage.x==CONTINUUM_CLUSTER_ENTRY){return near;}\n  return vesselContinuumFarShade(v,front);' : (damaged ? 'return near;' : 'if(F.screen.x< -1.0){return near+vec4f(hullDamage.scale.xxx,0.0);}\n  return near;')}
}
${damaged ? `// The samples a holed vessel's clusters keep: none where shot has holed her timber, parted her rope or torn her canvas.
fn ${fnName}Mask(v:ContinuumVarying,front:bool)->u32 {
  if(v.coverage.x!=CONTINUUM_CLUSTER_ENTRY||!continuumFlagged(continuumRecords[0u],CONTINUUM_DAMAGED)){return 0xffffffffu;}
  return select(0u,0xffffffffu,vesselSurvives(vesselContinuumBoat(v)));
}` : ''}
`;

// In-pass TBDR masked visibility prepass for damaged ships (AGENTS.md rule 2): runs only lightweight hole/rope/tear
// survival tests (zero textures, zero lighting) with writeMask: 0 so vesselShade executes at depthCompare: 'equal'
// with zero @builtin(sample_mask) and full hardware Early-Z/HSR.
const VESSEL_CONTINUUM_VISIBILITY_MASK = Object.freeze({
  prelude: () => NOISE_WGSL + /* wgsl */`
struct VesselVisCrater { at:vec3f, packed:u32 };
struct VesselVisDamage { scale:vec4f, level:vec4f, holes:array<vec4f,${HULL_HOLE_LIMIT}>, flows:array<vec4f,${HULL_HOLE_LIMIT}>, craters:array<VesselVisCrater,${HULL_CRATER_LIMIT}> };
@group(2) @binding(0) var<uniform> vesselVisDamage:VesselVisDamage;
@group(2) @binding(1) var<storage,read> vesselVisAssembly:array<f32>;
`,
  own: true,
  varyings: [['local', 'vec3f'], ['uv', 'vec2f'], ['damage', 'f32'], ['material', 'u32', true]],
  wgsl: () => /* wgsl */`
fn vesselContinuumVisibilityVarying(s:ContinuumSurface,v:ptr<function,ContinuumVisibilityVarying>) {
  (*v).local=vec3f(0.0);(*v).uv=vec2f(0.5);(*v).damage=0.0;(*v).material=0u;
  if(s.what!=CONTINUUM_CLUSTER_ENTRY||s.vertex==CONTINUUM_NO_VERTEX){return;}
  let data=continuumKindData(s.record);
  let head=continuumPoses[data];
  let word=shipRiderWord(s.vertex);
  if((word&SHIP_RIDER_LINE)!=0u){
    let at=u32(head.z)+(word&0x3fffffffu)*3u;
    let r0=continuumPoses[at];let r1=continuumPoses[at+1u];let r2=continuumPoses[at+2u];
    (*v).local=r0.xyz;(*v).uv=vec2f(r0.w,r1.w);(*v).material=u32(max(r2.x,0.0));
    return;
  }
  let o=word*9u;
  (*v).local=vec3f(vesselVisAssembly[o],vesselVisAssembly[o+1u],vesselVisAssembly[o+2u]);
  let n=vec3f(vesselVisAssembly[o+3u],vesselVisAssembly[o+4u],vesselVisAssembly[o+5u]);
  (*v).uv=vec2f(vesselVisAssembly[o+7u],vesselVisAssembly[o+8u]);
  var material=u32(max(vesselVisAssembly[o+6u],0.0));
  let colours=continuumPoses[u32(head.x)+word*u32(head.y)].w;
  if(colours>0.5){material=${VESSEL_COLOURS_MATERIAL}u+u32(round(colours));}
  (*v).material=material;
  (*v).damage=max(s.wear,shipDamageOf(n));
}
fn vesselVisWood(m:u32)->bool {
  return m==0u||m==1u||m==5u||m==6u||m==7u||m==10u||m==14u||m==15u||m==16u||m==17u||m==18u||m==20u||m==21u||m==23u||m==24u||m==26u;
}
fn vesselVisInHole(p:vec3f)->bool {
  let count=min(u32(vesselVisDamage.scale.w),${HULL_HOLE_LIMIT}u);
  if(count==0u){return false;}
  let metres=p*vesselVisDamage.scale.xyz;
  for(var i=0u;i<count;i++){
    let hole=vesselVisDamage.holes[i];
    let d=metres-hole.xyz;
    if(abs(d.x)>1.2){continue;}
    let distance=length(d.yz*vec2f(1.0,.82));
    if(distance>hole.w*1.8+.08){continue;}
    let around=d.yz/max(length(d.yz),.0001);
    let ragged=.84+.55*gnoise(around*1.7+hole.xz*9.0)+.2*gnoise(vec2f(metres.z*22.0,metres.y*48.0));
    if(distance<hole.w*ragged){return true;}
  }
  return false;
}
fn vesselVisCanvasTorn(uv:vec2f,p:vec3f,material:u32,damage:f32)->bool {
  let warpTear=gnoise(vec2f(uv.x*42.0+floor(uv.x*10.0)*3.7,uv.y*8.5));
  let shotTear=gnoise(vec2f(uv.x*16.0+p.x*2.1,uv.y*16.0+p.y*1.9));
  let threadFray=gnoise(vec2f(uv.x*170.0,uv.y*55.0));
  let seamWeakness=(1.0-smoothstep(0.0,0.14,abs(fract(uv.x*10.0)-0.5)))*0.18;
  let squareEdge=min(min(uv.x,1.0-uv.x),min(uv.y,1.0-uv.y));
  let triangleEdge=min(min(uv.x,uv.y),(1.0-uv.x-uv.y)*0.70710678);
  let keepRim=(1.0-smoothstep(0.0,0.035,select(squareEdge,triangleEdge,material==13u)))*0.35;
  let value=warpTear*0.48+shotTear*0.34+threadFray*0.18+seamWeakness-keepRim;
  let threshold=clamp(0.96-damage*0.56,0.24,0.92);
  return value>threshold;
}
fn vesselContinuumVisibilityMask(v:ContinuumVisibilityVarying,front:bool)->u32 {
  if(v.coverage.x!=CONTINUUM_CLUSTER_ENTRY||!continuumFlagged(continuumRecords[0u],CONTINUUM_DAMAGED)){return 0xffffffffu;}
  let m=v.material;
  if(u32(vesselVisDamage.scale.w)>0u && vesselVisWood(m) && vesselVisInHole(v.local)){return 0u;}
  if((m==2u||m==12u||m==19u) && v.damage>0.58 && gnoise(vec2f((v.local.x+v.local.z)*32.0,v.local.y*48.0))>1.18-v.damage*0.65){return 0u;}
  if((m==9u||m==13u) && v.damage>0.04 && vesselVisCanvasTorn(v.uv,v.local,m,v.damage)){return 0u;}
  return 0xffffffffu;
}
`,
});

// Her shadow (js/wgsl/continuum-cut.js, a material's shadow): her canvas apart from the rest, its depth into her canvas
// map with what it lets through of the sun, by its weave, seams and hems and how wet it is (js/wgsl/vessel.js
// CANVAS_OPTICS), and all else into her solid map. Her canvas is told by her assembly's material, which her atlas
// vertex's word is (js/wgsl/ship-kinds.js); her lines and her far body cast solid. Her surface moisture and its lookup
// are its group 2 (js/shadows.js createVesselShadows wetness).
const VESSEL_CONTINUUM_SHADOW = Object.freeze({
  prelude: () => CANVAS_OPTICS + `@group(2) @binding(0) var<storage,read> vesselShadowMoisture:array<vec2f>;
@group(2) @binding(1) var<storage,read> vesselShadowWet:array<u32>;
`,
  own: true, canvas: true,
  varyings: [['uv', 'vec2f'], ['wet', 'f32'], ['material', 'u32', true]],
  wgsl: () => /* wgsl */`
fn vesselContinuumShadowVarying(s:ContinuumSurface,v:ptr<function,ContinuumShadowVarying>) {
  (*v).uv=vec2f(0.5);(*v).wet=0.0;(*v).material=0u;
  if(s.what!=CONTINUUM_CLUSTER_ENTRY){
    if(s.what==CONTINUUM_FAR_ENTRY&&(s.word>>24u)==1u){(*v).material=9u;}
    return;
  }
  let word=shipRiderWord(s.vertex);
  if((word&SHIP_RIDER_LINE)!=0u){return;}
  (*v).material=u32(max(bitcast<f32>(s.word),0.0));
  (*v).uv=continuumUV(s.vertex);
  (*v).wet=vesselShadowMoisture[vesselShadowWet[word]].x;
}
fn vesselContinuumShadowCanvas(v:ContinuumShadowVarying)->bool { return v.material==9u||v.material==13u||v.material==29u||v.material==30u; }
fn vesselContinuumShadowTransmit(v:ContinuumShadowVarying)->vec3f {
  let sailThick=canvasThickness(v.uv,v.material);
  let flagEdge=min(min(v.uv.x,1.0-v.uv.x),min(v.uv.y,1.0-v.uv.y));
  let flagThick=0.72+0.35*(1.0-smoothstep(0.0,0.025,flagEdge));
  let isFlag=v.material==29u||v.material==30u;
  return canvasTransmission(select(sailThick,flagThick,isFlag)*canvasWetDepth(v.wet),abs(dot(normalize(v.normal),SH.sun.xyz)));
}
`,
});

const vesselContinuumMaterial = (capture, damaged = true, variant = 'full') => {
  const fnName = damaged
    ? 'vesselContinuum'
    : variant === 'solid'
      ? 'vesselContinuumSolid'
      : variant === 'canvas'
        ? 'vesselContinuumCanvas'
        : 'vesselContinuumIntact';
  return Object.freeze({
    name: fnName, prelude: vesselContinuumPrelude(capture, damaged, variant), core: false, data: Object.freeze({ group: 2, binding: 0 }),
    varyings: [['local', 'vec3f'], ['normalLocal', 'vec3f'], ['uv', 'vec2f'], ['wet', 'vec2f'], ['damage', 'f32'], ['colour', 'vec3f'], ['material', 'u32', true]],
    wgsl: vesselContinuumWGSL(damaged, fnName, capture),
    salt: 7,
    // Sails, planking and her lines are open shells, lit from whichever side is seen.
    cullMode: 'none', air: true, capture: true, mask: damaged, visibility: !capture,
    visibilityMask: !capture && damaged ? VESSEL_CONTINUUM_VISIBILITY_MASK : null,
    shadow: capture ? null : (damaged ? VESSEL_CONTINUUM_SHADOW : null),
  });
};
const VESSEL_CONTINUUM_FAR_MATERIAL = Object.freeze({
  name: 'vesselContinuumFar',
  prelude: vesselFarPreludeWGSL,
  core: false,
  data: Object.freeze({ group: 2, binding: 0 }),
  varyings: [['colour', 'vec3f']],
  wgsl: () => /* wgsl */`
fn vesselContinuumFarVarying(s:ContinuumSurface,v:ptr<function,ContinuumVarying>) {
  let colourWord=select(continuumType(s.model,${SHIP_CONTINUUM_MATERIAL.splat}u),s.word,s.what==CONTINUUM_FAR_ENTRY);
  let colour=unpack4x8unorm(colourWord).rgb;
  (*v).colour=colour*colour;
}
fn vesselContinuumFarShade(v:ContinuumVarying,front:bool)->vec4f {
  let n=normalize(v.normal)*select(select(-1.0,1.0,front),1.0,v.coverage.x==CONTINUUM_SPLAT_ENTRY);
  let toSun=normalize(F.sunDir.xyz);
  let eye=normalize(continuumEye()-v.world);
  let reach=continuumOpticLight(n,toSun,v.optics);
  let sunLight=sunIlluminance()*sunVis[0]*step(0.0,toSun.y);
  let lit=max(dot(n,toSun),0.0)*reach.x+reach.y;
  let skyLight=skyAtmo(normalize(vec3f(n.x*0.35,max(n.y,0.14),n.z*0.35)))*reach.z;
  let skyZen=skyAtmo(vec3f(0.0,0.25,0.0));
  let seaIrr=skyZen*0.85+sunLight*max(toSun.y,0.0)*0.28+lunarIlluminance()*sunVis[1]*max(lunarDirection().y,0.0)*0.28;
  let seaLight=(skyZen*0.45+F.waterCol.rgb*seaIrr*0.65)*reach.z;
  let f0=vec3f(0.04);
  var col=v.colour*vesselAmbient(n,skyLight,seaLight)*0.82+(v.colour/PI)*sunLight*lit+vesselSpecular(n,eye,toSun,0.86,f0)*sunLight*max(dot(n,toSun),0.0)*reach.x;
  col+=lunarSurface(n,eye,v.colour,0.86,f0,vec3f(sunVis[1]));
  if(F.screen.x< -1.0){col+=vesselShadow(v.world,n);}
  return vec4f(continuumAir(col,v.world),1.0);
}
`,
  salt: 7,
  cullMode: 'none', air: true, capture: false, mask: false, visibility: true, shadow: null,
});

// Her material in the scene (intact solid/canvas/mixed specialized pipelines + far-body/splat pipeline + damaged variant), and capture.
export const VESSEL_CONTINUUM_MATERIAL = vesselContinuumMaterial(false, true, 'full');
export const VESSEL_CONTINUUM_INTACT_MATERIAL = vesselContinuumMaterial(false, false, 'full');
export const VESSEL_CONTINUUM_SOLID_MATERIAL = vesselContinuumMaterial(false, false, 'solid');
export const VESSEL_CONTINUUM_CANVAS_MATERIAL = vesselContinuumMaterial(false, false, 'canvas');
export const VESSEL_CONTINUUM_CAPTURE_MATERIAL = vesselContinuumMaterial(true, true, 'full');

// The one select and shadow program, her material's specialized intact/far/damaged views and, under water, its capture; once a device.
export function requestVesselContinuumPrograms({ device, shader, format, samples, waterOptics = null }) {
  return requestOnce(device, `vessel continuum ${format} ${samples}`, async () => {
    const [programs, view, viewIntact, viewSolid, viewCanvas, viewFar] = await Promise.all([
      requestContinuumPrograms({ device, shader, shadowFormat: 'depth32float' }),
      requestContinuumView({ device, shader, material: VESSEL_CONTINUUM_MATERIAL, format, samples }),
      requestContinuumView({ device, shader, material: VESSEL_CONTINUUM_INTACT_MATERIAL, format, samples }),
      requestContinuumView({ device, shader, material: VESSEL_CONTINUUM_SOLID_MATERIAL, format, samples }),
      requestContinuumView({ device, shader, material: VESSEL_CONTINUUM_CANVAS_MATERIAL, format, samples }),
      requestContinuumView({ device, shader, material: VESSEL_CONTINUUM_FAR_MATERIAL, format, samples }),
    ]);
    const capture = await requestContinuumCapture(waterOptics, VESSEL_CONTINUUM_CAPTURE_MATERIAL).catch((error) => {
      console.error('Vessel continuum capture:', error);
      return null;
    });
    return { programs, view, viewIntact, viewSolid, viewCanvas, viewFar, capture };
  });
}

// Each model's body, once a device: the bake checked against the ship as built here (js/ship-mesh.js), her riders
// renumbered onto her assembly as built, and her per-cluster material classes uploaded for GPU view/shadow partitioning.
export function loadVesselContinuumBody(device, asset, { fetchAsset = fetch } = {}) {
  return requestOnce(device, `vessel continuum body ${asset.model.id}`, async () => {
    const { manifest, words } = await loadShipContinuum({ ids: [`player-${asset.model.id}`], sources: [asset], label: `${asset.model.id} continuum`, fetchAsset });
    const uploaded = uploadContinuumAtlas(device, words, `${asset.model.id} vessel`);
    const clusterClasses = uploadShipClusterClasses(device, words, `${asset.model.id} vessel`);
    return { manifest: manifest[0], words, ...uploaded, clusterClasses };
  });
}

/**
 * One vessel in the continuum: a scene of her one record over her own posed vertices. `pose` is her pose pass
 * (js/vessel-pose.js), `frame` the frame's uniform buffer, `shadows` her own shadow (js/shadows.js createVesselShadows),
 * whose frame her coarse cut is cut to and cast by.
 */
export function createVesselContinuum({ device, programs, body, asset, pose, frame, shadows, holesUBO = null, vertexBuffer = null, identity, samples = 4, label = 'vessel' }) {
  const { runtime } = asset.model, types = body.types;
  if (types.length !== 1 || body.manifest.source.indices !== asset.indices.length) throw Error(`${label} continuum holds another assembly`);
  const { room } = continuumRoom(types, [1]);
  const scene = createContinuumScene({
    device, atlas: body, programs: programs.programs, capacity: 1, room, view: programs.view, poses: pose.buffer,
    frame, shadowUniform: shadows.uniform, samples, label, profile: 'ships',
  });
  // Her RIDER header (js/wgsl/ship-kinds.js): her posed vertices from vec4f 0, two a vertex; her lines after them; and
  // design units to her type's metres, as her hull program scales her (js/wgsl/caravel.js rigVertex), over her record's scale.
  const header = new Float32Array(SHIP_RIDER_HEADER * 4);
  header.set([0, 2, pose.vertexCount * 2, pose.lineVertexCount], 0);
  let sent = '';
  let shown = false;
  const shadowOwn = [{ binding: 0, resource: { buffer: shadows.wetness.moisture } }, { binding: 1, resource: { buffer: shadows.wetness.lookup } }];
  const visibilityOwn = holesUBO && vertexBuffer
    ? [{ binding: 0, resource: { buffer: holesUBO } }, { binding: 1, resource: { buffer: vertexBuffer } }]
    : null;
  const capture = { draw: null, key: null };
  const partition = body.clusterClasses
    ? createShipClusterPartition({ device, scene, clusterClasses: body.clusterClasses, mode: 'view+shadow', label })
    : null;
  let intactData = null;
  let solidData = null;
  let canvasData = null;
  let damagedData = null;
  let farData = null;
  return {
    scene,
    // Her place this frame, from her boat state: where she floats and how she lies, at her scale over the model's; cut
    // finer when she is the player's own or aimed at; her clusters alone, masked by her damage, once she is holed;
    // `reach` how far past her hull her detail reaches (her let-go iron, her mooring lines).
    place(boat, { important = false, damaged = false, reach = 0 } = {}) {
      const scale = (boat.length ?? runtime.length) / runtime.length;
      header.set([(boat.beam ?? runtime.beam) / 3.6 / scale, vesselVerticalScale(boat) / scale, (boat.length ?? runtime.length) / 12 / scale], 4);
      const key = `${header[4]},${header[5]},${header[6]}`;
      if (key !== sent) { sent = key; device.queue.writeBuffer(pose.buffer, pose.headerAt * 16, header); }
      scene.place(0, {
        position: [boat.x ?? 0, boat.heave ?? 0, boat.z ?? 0], scale, turn: shipContinuumTurn(((boat.heading ?? 0) * Math.PI) / 180, boat.pitch ?? 0, boat.roll ?? 0),
        type: 0, kind: CONTINUUM_KIND.RIDER, flags: (important ? CONTINUUM_IMPORTANT_FLAG : 0) | (damaged ? CONTINUUM_DAMAGED : 0),
        pose: pose.headerAt, seed: identity, reach, identity,
      });
      scene.send(0, 1);
    },
    // Her cut, in the frame's compute pass; when she is not shown, nothing of her is listed. Her shadow frame is fitted
    // every frame, so her coarse cut is always made: the water captures it whether or not she casts.
    encode(pass, visible) {
      shown = Boolean(visible);
      scene.setCount(shown ? 1 : 0);
      scene.setShadows(true);
      scene.encode(pass);
      partition?.encode(pass);
    },
    get damaged() { return scene.flagged(0, CONTINUUM_DAMAGED); },
    // The scene pass: her clusters, lines, far body and splat, each keeping its own samples. `groups(pipeline)` gives
    // her own resources and lighting, groups 0 and 1. Both intact and damaged ships lay per-sample depth first (intact
    // unmasked; damaged masked for holes/parted ropes/torn sails) so cluster shading always runs at depthCompare: 'equal'
    // with zero @builtin(sample_mask) and full hardware Early-Z/HSR. Intact ships dispatch GPU-partitioned pure solid,
    // pure sail-canvas, and mixed/flag cluster lists to specialized low-register shaders within the same physical cut.
    draw(pass, groups) {
      if (!shown) return;
      const isDamaged = this.damaged;
      if (isDamaged) {
        scene.drawVisibility(pass, { own: visibilityOwn });
      } else {
        scene.drawVisibility(pass, { program: programs.viewIntact?.visibility ?? programs.view.visibility });
      }
      if (!isDamaged && partition && programs.viewSolid?.pipeline && programs.viewCanvas?.pipeline && programs.viewIntact?.pipeline) {
        const solidPipe = programs.viewSolid.pipeline;
        solidData ??= scene.dataGroup(solidPipe, programs.viewSolid.material);
        const [solidOwn, solidLighting] = groups(solidPipe, false);
        pass.setPipeline(solidPipe);
        pass.setBindGroup(0, solidOwn); pass.setBindGroup(1, solidLighting); pass.setBindGroup(2, solidData);
        partition.draw(pass, 'solidLarge', 'color');
        partition.draw(pass, 'solidSmall', 'color');

        const canvasPipe = programs.viewCanvas.pipeline;
        canvasData ??= scene.dataGroup(canvasPipe, programs.viewCanvas.material);
        const [canvasOwn, canvasLighting] = groups(canvasPipe, false);
        pass.setPipeline(canvasPipe);
        pass.setBindGroup(0, canvasOwn); pass.setBindGroup(1, canvasLighting); pass.setBindGroup(2, canvasData);
        partition.draw(pass, 'canvasLarge', 'color');
        partition.draw(pass, 'canvasSmall', 'color');

        const mixedPipe = programs.viewIntact.pipeline;
        intactData ??= scene.dataGroup(mixedPipe, programs.viewIntact.material);
        const [mixedOwn, mixedLighting] = groups(mixedPipe, false);
        pass.setPipeline(mixedPipe);
        pass.setBindGroup(0, mixedOwn); pass.setBindGroup(1, mixedLighting); pass.setBindGroup(2, intactData);
        partition.draw(pass, 'mixedLarge', 'color');
        partition.draw(pass, 'mixedSmall', 'color');
      } else {
        const clusterView = !isDamaged && programs.viewIntact?.pipeline ? programs.viewIntact : programs.view;
        const clusterPipe = clusterView.pipeline;
        const clusterData = isDamaged
          ? (damagedData ??= scene.dataGroup(clusterPipe, clusterView.material))
          : (intactData ??= scene.dataGroup(clusterPipe, clusterView.material));
        const [own, lighting] = groups(clusterPipe, false);
        pass.setPipeline(clusterPipe);
        pass.setBindGroup(0, own); pass.setBindGroup(1, lighting); pass.setBindGroup(2, clusterData);
        for (let index = 0; index < 2; index++) scene.drawList(pass, index, 'color');
      }
      if (programs.viewFar?.pipeline) {
        const farPipe = programs.viewFar.pipeline;
        farData ??= scene.dataGroup(farPipe, programs.viewFar.material);
        const [farOwn, farLighting] = groups(farPipe, true);
        pass.setPipeline(farPipe);
        pass.setBindGroup(0, farOwn); pass.setBindGroup(1, farLighting); pass.setBindGroup(2, farData);
        for (let index = 2; index < 4; index++) scene.drawList(pass, index, 'color');
      }
    },
    // Her shadow (js/shadows.js castWith): her coarse cut, GPU-partitioned so pure solid clusters only cast into her
    // solid map and canvas/flag clusters (plus mixed boundary clusters) cast into her canvas map.
    cast(pass, cloth) {
      if (!shown) return;
      if (partition) {
        scene.drawShadow(pass, {
          part: cloth ? 'canvas' : 'solid',
          own: shadowOwn,
          drawClusters: (p) => partition.draw(p, cloth ? 'shadowCanvas' : 'shadowSolid', 'shadow'),
        });
      } else {
        scene.drawShadow(pass, { part: cloth ? 'canvas' : 'solid', own: shadowOwn });
      }
    },
    // Seen from under (or just over) the water: her coarse cut. `entries` her group 0's entries for the capture, made
    // anew when `key` changes (a resize).
    drawCapture(pass, above, entries, key) {
      if (!shown || !programs.capture) return;
      if (capture.key !== key || !capture.draw) { capture.key = key; capture.draw = continuumCaptureDraw(programs.capture, entries(), shadows); }
      capture.draw.draw(pass, [scene], above);
    },
    // What the census reads of the scene pass (js/continuum-census.js).
    continuumDraws: () => (shown ? [...scene.continuumDraws(), ...(partition ? partition.continuumDraws() : [])] : []),
    destroy() { partition?.destroy(); scene.destroy(); },
  };
}
