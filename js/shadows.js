import { HULL_VERTICAL_SCALE } from './hull.js';

export function shadowMeshData(mesh,meshIndices=null) {
  const bounds=[Infinity,Infinity,Infinity,-Infinity,-Infinity,-Infinity],solid=[],canvas=[];
  let sailingRig=false;
  for(let i=0;i<mesh.length;i+=9)for(let axis=0;axis<3;axis++){
    bounds[axis]=Math.min(bounds[axis],mesh[i+axis]);bounds[axis+3]=Math.max(bounds[axis+3],mesh[i+axis]);
  }
  for(let i=0;i<(meshIndices?meshIndices.length:mesh.length/9);i+=3){
    const a=meshIndices?meshIndices[i]:i,b=meshIndices?meshIndices[i+1]:i+1,c=meshIndices?meshIndices[i+2]:i+2;
    const material=Math.floor(mesh[a*9+6]);(material===9 || material===13 || material===29 || material===30 ? canvas:solid).push(a,b,c);
    if((material===9 || material===13) && mesh[a*9+6]!==material)sailingRig=true;
  }
  // Rotating yards and the lateen stay inside this conservative swept envelope.
  if(sailingRig){
    bounds[0]=Math.min(bounds[0],-3.8);bounds[3]=Math.max(bounds[3],3.8);
    bounds[2]=Math.min(bounds[2],-7.5);bounds[5]=Math.max(bounds[5],7.5);
  }
  return {bounds,solid:new Uint32Array(solid),canvas:new Uint32Array(canvas)};
}

// Boat-relative coordinates retain precision during long voyages. Fit only the
// caster footprint: water receivers project into it even at very low sun angles.
export function fitVesselShadow(out,hull,sun,bounds,resolution,enabled=true,tideY=0) {
  const [sx,sy,sz]=sun;
  const horizontal=Math.hypot(sx,sz);
  const rx=horizontal>1e-5?sz/horizontal:1,rz=horizontal>1e-5?-sx/horizontal:0;
  const ux=sy*rz,uy=sz*rx-sx*rz,uz=-sy*rx;
  // Rotation-invariant bounding sphere around the hull's local origin so roll, pitch,
  // and yaw never resize texels, shift depth range, or swim shadows across deck and sails.
  const sxH=hull[12]/3.6,syH=hull[3]>0?hull[3]:HULL_VERTICAL_SCALE,szH=hull[13]/12;
  const rxMax=Math.max(Math.abs(bounds[0]),Math.abs(bounds[3]))*sxH;
  const ryMax=Math.max(Math.abs(bounds[1]),Math.abs(bounds[4]))*syH;
  const rzMax=Math.max(Math.abs(bounds[2]),Math.abs(bounds[5]))*szH;
  const radius=Math.ceil((Math.hypot(rxMax,ryMax,rzMax)+2.0)*2)/2;
  const width=radius*2,height=radius*2;
  const tx=width/resolution,ty=height/resolution;
  const zmin=-radius-2,zmax=radius+2,depth=zmax-zmin;
  out.fill(0);out[0]=rx*2/width;out[8]=rz*2/width;out[12]=0;
  out[1]=ux*2/height;out[5]=uy*2/height;out[9]=uz*2/height;out[13]=0;
  out[2]=-sx/depth;out[6]=-sy/depth;out[10]=-sz/depth;out[14]=-zmin/depth;out[15]=1;
  out.set(hull.subarray(16,19),16);out[19]=enabled && sy>0?1:0;
  out.set(sun,20);out[23]=depth;out[24]=tx;out[25]=ty;out[27]=Number.isFinite(tideY)?tideY:0;
  return out;
}

// Array layers share three texture bindings across the whole scene. Each vessel
// renders into its own layer; adding a ship does not exhaust mobile texture slots.
export function createSceneShadows(device,count=2,resolution=2048){
  if(!Number.isSafeInteger(count)||count<1||count>9)throw new RangeError('Invalid fleet shadow size');
  const T=GPUTextureUsage,B=GPUBufferUsage;
  const textures=['depth32float','depth32float','rgba16float'].map((format,i)=>device.createTexture({label:'fleet shadow '+i,size:[resolution,resolution,count],format,usage:T.RENDER_ATTACHMENT|T.TEXTURE_BINDING}));
  const uniform=device.createBuffer({label:'fleet shadow frames',size:112*count,usage:B.UNIFORM|B.COPY_DST});
  const noLandShadow=device.createBuffer({label:'no land sea shadow frame',size:112,usage:B.UNIFORM|B.COPY_DST});
  const frames=new Float32Array(28*count),compare=device.createSampler({compare:'less-equal',minFilter:'linear',magFilter:'linear'}),linear=device.createSampler({minFilter:'linear',magFilter:'linear',mipmapFilter:'linear'});
  return {resolution,
    sources:{uniform:{buffer:uniform},solid:textures[0].createView({dimension:'2d-array'}),compare,canvas:textures[1].createView({dimension:'2d-array'}),filter:textures[2].createView({dimension:'2d-array'}),linear},
    layer(index){return {views:textures.map(t=>t.createView({dimension:'2d',baseArrayLayer:index,arrayLayerCount:1}))};},
    update(vessels){if(vessels.length!==count)throw new Error('Shadow roster changed without rebuilding resources');for(let i=0;i<count;i++)frames.set(vessels[i].shadows.data,i*28);device.queue.writeBuffer(uniform,0,frames);},
    bind(pipe){return device.createBindGroup({layout:pipe.getBindGroupLayout(1),entries:[{buffer:uniform},textures[0].createView({dimension:'2d-array'}),compare,textures[1].createView({dimension:'2d-array'}),textures[2].createView({dimension:'2d-array'}),linear].map((resource,binding)=>({binding,resource}))});},
    // The sea reads only its baked shadows, which keeps it inside the fragment stage's texture limit.
    bindSea(pipe,seaShadow,landShadows=null){return device.createBindGroup({layout:pipe.getBindGroupLayout(1),entries:[{binding:0,resource:{buffer:uniform}},{binding:5,resource:linear},{binding:6,resource:seaShadow},{binding:7,resource:{buffer:landShadows?.uniform??noLandShadow}}]});},
    destroy(){uniform.destroy();noLandShadow.destroy();for(const t of textures)t.destroy();},
  };
}

// A vessel's shadow: its frame, fitted to her each frame, and its two maps (solid depth; canvas depth and what the
// canvas lets through). What casts into them is her caster's (castWith): the ship continuum's coarse cut of her
// (js/vessel-continuum.js, her canvas by its material's shadow, reading `wetness`), called once a map with `cloth` and
// `own(pipeline)`, this shadow's group 0 for a program that reads her hull, this frame, her surface moisture and its
// lookup (js/wgsl/shadows.js SHADOW_CAST, which the receivers' test casts with).
export function createVesselShadows({device,hullUBO,mesh,meshIndices=null,resolution=2048,wetness=null,targets=null}) {
  const B=GPUBufferUsage,T=GPUTextureUsage;
  const data=new Float32Array(28),parts=shadowMeshData(mesh,meshIndices);
  const uniform=device.createBuffer({label:'vessel shadow frame',size:112,usage:B.UNIFORM|B.COPY_DST});
  const depth=label=>device.createTexture({label,size:[resolution,resolution],format:'depth32float',usage:T.RENDER_ATTACHMENT|T.TEXTURE_BINDING});
  const solid=targets?null:depth('solid shadow'),canvas=targets?null:depth('canvas shadow');
  const transmission=targets?null:device.createTexture({label:'canvas shadow transmission',size:[resolution,resolution],format:'rgba16float',usage:T.RENDER_ATTACHMENT|T.TEXTURE_BINDING});
  const views=targets?.views??[solid.createView(),canvas.createView(),transmission.createView()];
  const compare=device.createSampler({compare:'less-equal',minFilter:'linear',magFilter:'linear'});
  const linear=device.createSampler({minFilter:'linear',magFilter:'linear'});
  const fallback=wetness?[]:[device.createBuffer({size:8,usage:B.STORAGE}),device.createBuffer({size:mesh.length/9*4,usage:B.STORAGE})];
  const moisture=wetness?.state??fallback[0],lookup=wetness?.lookup??fallback[1];
  const groups=new Map();
  const own=pipe=>{
    if(!groups.has(pipe))groups.set(pipe,device.createBindGroup({layout:pipe.getBindGroupLayout(0),entries:[
      {binding:0,resource:{buffer:hullUBO}},{binding:1,resource:{buffer:uniform}},
      {binding:2,resource:{buffer:moisture}},{binding:3,resource:{buffer:lookup}},
    ]}));
    return groups.get(pipe);
  };
  const passes=[0,1].map(i=>({
    label:i?'canvas shadows':'solid shadows',
    colorAttachments:i?[{view:views[2],clearValue:[0,0,0,0],loadOp:'clear',storeOp:'store'}]:[],
    depthStencilAttachment:{view:views[i],depthClearValue:1,depthLoadOp:'clear',depthStoreOp:'store'},
  }));
  let caster=null;
  return {
    uniform,data,
    // What wets her canvas, for a caster that lets light through it (js/vessel-continuum.js).
    wetness:{moisture,lookup},
    castWith(cast){caster=cast;},
    update(hull,sun,enabled,tideY=0){fitVesselShadow(data,hull,sun,parts.bounds,resolution,enabled,tideY);device.queue.writeBuffer(uniform,0,data);},
    encode(encoder,profiler,extraSolid,timingPrefix=''){
      if(!data[19])return;
      for(let i=0;i<2;i++){
        passes[i].timestampWrites=profiler?.writes(timingPrefix+(i?'Canvas shadows':'Solid shadows'));
        const pass=encoder.beginRenderPass(passes[i]);
        caster?.(pass,i===1,own);
        if(i===0)extraSolid?.(pass);pass.end();
      }
    },
    bind(pipe){return device.createBindGroup({layout:pipe.getBindGroupLayout(1),entries:[
      {binding:0,resource:{buffer:uniform}},{binding:1,resource:views[0]},{binding:2,resource:compare},
      {binding:3,resource:views[1]},{binding:4,resource:views[2]},{binding:5,resource:linear},
    ]});},
    destroy(){solid?.destroy();canvas?.destroy();transmission?.destroy();uniform.destroy();for(const b of fallback)b.destroy();},
  };
}

// Radii the land shadow box may take. Its texels change size only when the box moves from one to the
// next, and the next is held until the need has left it by a margin, so a camera that bobs at a step's
// edge does not flick the whole map between two scales.
export const LAND_SHADOW_RADII = Object.freeze([185, 220, 260, 300, 340]);
export function landShadowRadiusStep(wanted, held = 0) {
  const fit = LAND_SHADOW_RADII.find((radius) => radius >= wanted) ?? LAND_SHADOW_RADII.at(-1);
  return fit > held || wanted < fit * 0.95 ? fit : held;
}
// Where the box sits: ahead of the camera, so more of it lies in view.
function landShadowCentre(camera, radius) {
  const lead = Math.min(115, radius * 0.45);
  return [(camera?.x ?? 0) + (camera?.forward?.[0] ?? 0) * lead, (camera?.z ?? 0) + (camera?.forward?.[2] ?? 0) * lead];
}
// The lowest and highest ground across both the box's disc and the camera's 360° swept ring, so turning the camera in
// place already covers surrounding hills and never bumps the vertical relief span mid-turn.
export function landShadowRelief(groundAt, camera, radius) {
  const [x, z] = landShadowCentre(camera, radius);
  const camX = camera?.x ?? 0, camZ = camera?.z ?? 0;
  const sweep = radius + Math.min(115, radius * 0.45);
  let low = Infinity, high = -Infinity;
  const read = (px, pz) => { const y = groundAt(px, pz); if (Number.isFinite(y)) { low = Math.min(low, y); high = Math.max(high, y); } };
  read(x, z);
  read(camX, camZ);
  for (let i = 0; i < 16; i++) {
    const angle = i * Math.PI / 8, reach = radius * (i & 1 ? 0.55 : 1);
    read(x + Math.cos(angle) * reach, z + Math.sin(angle) * reach);
    if ((i & 1) === 0) read(camX + Math.cos(angle) * sweep, camZ + Math.sin(angle) * sweep);
  }
  return low <= high ? [low, high] : [NaN, NaN];
}
// Vertical relief spans the land shadow box may take. Stepping the span with hysteresis keeps
// `height` (`ty`) and `depth` constant as the camera turns or pans across hilly coastal terrain,
// preventing shadow-map texel grid resizes and vertical swimming.
export const LAND_SHADOW_RELIEF_SPANS = Object.freeze([96, 160, 240, 360, 512, 768, 1024]);
export function landShadowReliefStep(needed, held = 0) {
  const fit = LAND_SHADOW_RELIEF_SPANS.find((span) => span >= needed) ?? LAND_SHADOW_RELIEF_SPANS.at(-1);
  return fit > held || needed < fit * 0.80 ? fit : held;
}
// Casters are taken this far above the highest ground in the box: crowns, roofs and masts ashore.
const LAND_SHADOW_CASTER_RISE = 48;
const LAND_SHADOW_HEIGHT_STEP = 16;

// Fits the light's box to a disc of ground ahead of the camera. `low` and `high` are the lowest and
// highest ground in that disc; without them the ground is taken as level. The box is as tall as the
// disc looks from the sun, so a low sun spends its rows on ground and not on empty air, and as deep
// as the relief needs, so no height inside the disc falls out of it. Its centre moves in whole texels
// measured from the world's origin, so the texels stay on the same ground wherever the camera goes.
export function fitLandShadow(out, camera, groundY, sun, resolution = LAND_SHADOW_RESOLUTION, radius = 72, enabled = true, low = groundY, high = groundY, reliefSpan = 0, tideY = 0) {
  const [sx, sy, sz] = sun;
  const horizontal = Math.hypot(sx, sz);
  const rx = horizontal > 1e-5 ? sz / horizontal : 1;
  const rz = horizontal > 1e-5 ? -sx / horizontal : 0;
  const ux = sy * rz, uy = sz * rx - sx * rz, uz = -sy * rx;
  const [cxWorld, czWorld] = landShadowCentre(camera, radius);
  const seaFloorY = Math.min(0, Number.isFinite(tideY) ? tideY : 0);
  const cyWorld = Number.isFinite(groundY) ? Math.max(seaFloorY, groundY) : seaFloorY;
  const floor = Math.floor(Math.min(cyWorld, Number.isFinite(low) ? Math.max(seaFloorY, low) : cyWorld) / LAND_SHADOW_HEIGHT_STEP) * LAND_SHADOW_HEIGHT_STEP - 2;
  const top = Math.ceil((Math.max(cyWorld, Number.isFinite(high) ? high : cyWorld) + LAND_SHADOW_CASTER_RISE) / LAND_SHADOW_HEIGHT_STEP) * LAND_SHADOW_HEIGHT_STEP;
  const span = Math.max(top - floor, reliefSpan > 0 ? reliefSpan : 0);
  const midY = (floor + top) * 0.5;
  const boxFloor = midY - span * 0.5;
  const boxTop = midY + span * 0.5;
  // The uniform holds positions from a nearby origin, which keeps them exact in 32-bit floats.
  const originX = Math.round(cxWorld / 64) * 64;
  const originY = Math.round(cyWorld / 16) * 16;
  const originZ = Math.round(czWorld / 64) * 64;
  // The disc and its heights as the light sees them: across, up its own rows, and along its rays.
  // A 2 m lateral margin absorbs the 4-texel snap (locking full-, half-res canvas, and quarter-res sea shadows together).
  const up = Math.hypot(ux, uz), along = Math.max(0, uy);
  const width = Math.ceil(radius * 2 + 2);
  const rowLow = -radius * up + Math.min(boxFloor * along, boxTop * along), rowHigh = radius * up + Math.max(boxFloor * along, boxTop * along);
  const height = Math.max(Math.ceil(rowHigh - rowLow + 2), 1);
  const tx = width / resolution;
  const ty = height / resolution;
  // Centre in the light's own axes from the world's origin, snapped to 4 whole texels (locks solid, 1/2 cloth, and 1/4 sea grids).
  const snapX = tx * 4, snapY = ty * 4;
  const px = Math.round((rx * cxWorld + rz * czWorld) / snapX) * snapX;
  const py = Math.round((ux * cxWorld + uz * czWorld + (rowLow + rowHigh) / 2) / snapY) * snapY;
  const cx = px - (rx * originX + rz * originZ);
  const cy = py - (ux * originX + uy * originY + uz * originZ);
  // Anchor the depth range to the 64 m quantized origin so walking or bobbing never shifts depth quantization frame-to-frame.
  const pz0 = sy * originY;
  const reach = radius * horizontal + 72;
  const zmin = pz0 - reach - sy * boxTop;
  const zmax = pz0 + reach - sy * boxFloor;
  const depth = zmax - zmin;
  out.fill(0);
  out[0] = (rx * 2) / width; out[8] = (rz * 2) / width; out[12] = (-cx * 2) / width;
  out[1] = (ux * 2) / height; out[5] = (uy * 2) / height; out[9] = (uz * 2) / height; out[13] = (-cy * 2) / height;
  out[2] = -sx / depth; out[6] = -sy / depth; out[10] = -sz / depth; out[14] = -zmin / depth; out[15] = 1;
  out[16] = originX; out[17] = originY; out[18] = originZ;
  out[19] = enabled && sy > 0.01 ? 1 : 0;
  // The last marks this as the land's map, whose texels are too coarse for a penumbra's blocker search, for receivers
  // that read either kind.
  out.set(sun, 20); out[23] = depth; out[24] = tx; out[25] = ty; out[26] = 1; out[27] = Number.isFinite(tideY) ? tideY : 0;
  return out;
}

export const LAND_SHADOW_FORMAT = 'depth32float';
export const LAND_SHADOW_RESOLUTION = 2048;
export const LAND_SHADOW_NEAR_RADIUS = 38;
export const LAND_SHADOW_NEAR_MAX_CAM_DIST = 165;
// The land's canvas maps (far + near cascade) packed for receivers in one storage buffer (js/wgsl/shadows.js
// LAND_CLOTH_SHADOW): entry 0 is a header vec2u(side, nearValid), followed by far cloth [1 .. N] and near cloth
// [1 + N .. 2N]. Both cascades reuse the same render-target textures (zero extra texture VRAM or receiver slots).
const LAND_CLOTH_PACK_WGSL = /* wgsl */ `
@group(0) @binding(0) var clothDepth:texture_depth_2d;
@group(0) @binding(1) var clothColour:texture_2d<f32>;
@group(0) @binding(2) var<storage,read_write> clothPacked:array<vec2u>;
@group(0) @binding(3) var<uniform> packCfg:vec4u;
@compute @workgroup_size(8,8) fn landClothPack(@builtin(global_invocation_id) id:vec3u) {
  let size=textureDimensions(clothDepth);
  if(id.x>=size.x||id.y>=size.y){return;}
  if(id.x==0u&&id.y==0u&&packCfg.w!=0u){clothPacked[0]=vec2u(packCfg.y,packCfg.z);}
  let at=vec2i(id.xy);
  let colour=textureLoad(clothColour,at,0);
  let through=select(vec3f(1.0),clamp(colour.rgb/max(colour.a,0.000001),vec3f(0.0),vec3f(1.0)),colour.a>0.000001);
  clothPacked[packCfg.x+id.y*packCfg.y+id.x]=vec2u(pack4x8unorm(vec4f(through,1.0)),bitcast<u32>(textureLoad(clothDepth,at,0)));
}
`;
const landClothPackPipelines = new WeakMap();
function requestLandClothPackPipeline(device) {
  let pending = landClothPackPipelines.get(device);
  if (!pending) {
    const module = device.createShaderModule({ label: 'land canvas shadow pack', code: LAND_CLOTH_PACK_WGSL });
    pending = device.createComputePipelineAsync({
      label: 'land canvas shadow pack', layout: 'auto',
      compute: { module, entryPoint: 'landClothPack' },
    }).catch((err) => {
      if (landClothPackPipelines.get(device) === pending) landClothPackPipelines.delete(device);
      throw err;
    });
    landClothPackPipelines.set(device, pending);
  }
  return pending;
}
// The land's shadow: its frame, fitted ahead of the camera each frame, and its maps, as a vessel's are: solid depth,
// and canvas depth with what the canvas lets through. Everything ashore and every vessel of the fleet casts into the
// solid map; their canvas, by its material's shadow (js/wgsl/continuum-cut.js, a material's `canvas`), into the canvas
// map with its colour, half as fine (a sail's shadow is soft, and the map holds only the fleet's canvas). Receivers of
// the land's own group read the solid map and the canvas map packed in one storage buffer (js/wgsl/shadows.js
// LAND_CLOTH_SHADOW); those lit by its set (bind) read it as a vessel's (vesselShadow).
export function createLandShadows(device, resolution = LAND_SHADOW_RESOLUTION) {
  const B = GPUBufferUsage, T = GPUTextureUsage;
  const data = new Float32Array(28);
  const nearData = new Float32Array(28);
  let heldRadius = 0, heldReliefSpan = 0, heldNearReliefSpan = 0, heldSun = null, clothHeld = false, destroyed = false;
  // `uniform` is the active caster frame copied from nearUniform / farUniform per cascade pass so every shadow
  // caster across the entire engine automatically populates both cascades with zero extra caster bind groups.
  const uniform = device.createBuffer({ label: 'land shadow caster frame', size: 112, usage: B.UNIFORM | B.COPY_DST });
  const farUniform = device.createBuffer({ label: 'land shadow far frame', size: 112, usage: B.UNIFORM | B.COPY_SRC | B.COPY_DST });
  const nearUniform = device.createBuffer({ label: 'land shadow near frame', size: 112, usage: B.UNIFORM | B.COPY_SRC | B.COPY_DST });
  const nearResolution = resolution <= 1024 ? Math.max(512, resolution >> 1) : Math.min(1536, resolution);
  const clothResolution = resolution <= 1024 ? Math.max(256, resolution >> 2) : Math.max(1, resolution >> 1);
  const depth = (label, size) => device.createTexture({ label, size: [size, size], format: LAND_SHADOW_FORMAT, usage: T.RENDER_ATTACHMENT | T.TEXTURE_BINDING });
  const solid = depth('land solid shadow', resolution);
  const nearSolid = depth('land near solid shadow', nearResolution);
  const canvas = depth('land canvas shadow', clothResolution);
  const transmission = device.createTexture({
    label: 'land canvas shadow transmission',
    size: [clothResolution, clothResolution],
    format: 'rgba16float',
    usage: T.RENDER_ATTACHMENT | T.TEXTURE_BINDING,
  });
  // Initialize packed cloth buffer at creation: header=(clothResolution, 0), followed by far [1..N] and near [1+N..2N]
  // filled with (through=(1,1,1,1), depth=1.0) so receivers read "no cloth" from frame 0 with zero extra textures.
  const clothTexels = clothResolution * clothResolution;
  const packed = device.createBuffer({
    label: 'land canvas shadow packed',
    size: (1 + clothTexels * 2) * 8,
    usage: B.STORAGE,
    mappedAtCreation: true,
  });
  if (typeof packed.getMappedRange === 'function') {
    const init = new Uint32Array(packed.getMappedRange());
    init[0] = clothResolution;
    init[1] = 0;
    for (let i = 2; i < init.length; i += 2) { init[i] = 0xffffffff; init[i + 1] = 0x3f800000; }
    packed.unmap();
  }
  const makePackCfg = (label, vals) => {
    const buf = device.createBuffer({ label, size: 16, usage: B.UNIFORM | B.COPY_DST, mappedAtCreation: true });
    if (typeof buf.getMappedRange === 'function') {
      new Uint32Array(buf.getMappedRange()).set(vals);
      buf.unmap();
    } else {
      device.queue.writeBuffer(buf, 0, new Uint32Array(vals));
    }
    return buf;
  };
  const nearPackCfg = makePackCfg('land near cloth pack cfg', [1 + clothTexels, clothResolution, 1, 0]);
  const farPackWithNearCfg = makePackCfg('land far+near cloth pack cfg', [1, clothResolution, 1, 1]);
  const farPackOnlyCfg = makePackCfg('land far-only cloth pack cfg', [1, clothResolution, 0, 1]);
  const solidView = solid.createView();
  const nearSolidView = nearSolid.createView();
  const canvasView = canvas.createView();
  const transmissionView = transmission.createView();
  const compare = device.createSampler({ compare: 'less-equal', minFilter: 'linear', magFilter: 'linear' });
  const linear = device.createSampler({ minFilter: 'linear', magFilter: 'linear' });
  const nearPassDesc = {
    label: 'land near solid shadows',
    colorAttachments: [],
    depthStencilAttachment: { view: nearSolidView, depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'store' },
  };
  const passDesc = {
    label: 'land solid shadows',
    colorAttachments: [],
    depthStencilAttachment: { view: solidView, depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'store' },
  };
  const clothDesc = {
    label: 'land canvas shadows',
    colorAttachments: [{ view: transmissionView, clearValue: [0, 0, 0, 0], loadOp: 'clear', storeOp: 'store' }],
    depthStencilAttachment: { view: canvasView, depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'store' },
  };
  let pack = null, nearPackGroup = null, farPackWithNearGroup = null, farPackOnlyGroup = null;
  requestLandClothPackPipeline(device).then((compiled) => {
    if (destroyed) return;
    pack = compiled;
    const layout = pack.getBindGroupLayout(0);
    const makeGroup = (label, cfgBuf) => device.createBindGroup({
      label, layout,
      entries: [
        { binding: 0, resource: canvasView },
        { binding: 1, resource: transmissionView },
        { binding: 2, resource: { buffer: packed } },
        { binding: 3, resource: { buffer: cfgBuf } },
      ],
    });
    nearPackGroup = makeGroup('land near canvas shadow pack', nearPackCfg);
    farPackWithNearGroup = makeGroup('land far+near canvas shadow pack', farPackWithNearCfg);
    farPackOnlyGroup = makeGroup('land far-only canvas shadow pack', farPackOnlyCfg);
  }, () => {});
  const nearClothDesc = {
    label: 'land near canvas shadows',
    colorAttachments: [{ view: transmissionView, clearValue: [0, 0, 0, 0], loadOp: 'clear', storeOp: 'store' }],
    depthStencilAttachment: { view: canvasView, depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'store' },
  };
  const nearPackDesc = { label: 'land near canvas shadow pack' };
  const packDesc = { label: 'land canvas shadow pack' };
  const castCloth = (encoder, profiler, drawCloth, isNear, hasNear = false) => {
    const group = isNear ? nearPackGroup : (hasNear ? farPackWithNearGroup : farPackOnlyGroup);
    if (!pack || !group) return false;
    const rDesc = isNear ? nearClothDesc : clothDesc;
    const pDesc = isNear ? nearPackDesc : packDesc;
    rDesc.timestampWrites = profiler?.writes(isNear ? 'Land near canvas shadows' : 'Land canvas shadows');
    const cloth = encoder.beginRenderPass(rDesc);
    drawCloth?.(cloth);
    cloth.end();
    pDesc.timestampWrites = profiler?.writes(isNear ? 'Land near canvas shadow pack' : 'Land canvas shadow pack');
    const work = encoder.beginComputePass(pDesc);
    work.setPipeline(pack); work.setBindGroup(0, group);
    work.dispatchWorkgroups(Math.ceil(clothResolution / 8), Math.ceil(clothResolution / 8));
    work.end();
    return true;
  };
  return {
    resolution,
    nearResolution,
    format: LAND_SHADOW_FORMAT,
    uniform,
    farUniform,
    nearUniform,
    data,
    nearData,
    solidView,
    nearSolidView,
    canvasView,
    transmissionView,
    compare,
    linear,
    terrainResources: [
      [19, { buffer: farUniform }],
      [20, solidView],
      [21, compare],
      [24, { buffer: packed }],
      [25, { buffer: nearUniform }],
      [26, nearSolidView],
    ],
    // `groundAt(x, z)` gives the ground's height, from which both cascades take the relief they must hold.
    update(camera, groundY, sun, radius = 72, enabled = true, groundAt = null, tideY = 0) {
      heldRadius = landShadowRadiusStep(radius, heldRadius);
      const [low, high] = groundAt ? landShadowRelief(groundAt, camera, heldRadius) : [groundY, groundY];
      const seaFloorY = Math.min(0, Number.isFinite(tideY) ? tideY : 0);
      const cyWorld = Number.isFinite(groundY) ? Math.max(seaFloorY, groundY) : seaFloorY;
      const rawFloor = Math.floor(Math.min(cyWorld, Number.isFinite(low) ? Math.max(seaFloorY, low) : cyWorld) / LAND_SHADOW_HEIGHT_STEP) * LAND_SHADOW_HEIGHT_STEP - 2;
      const rawTop = Math.ceil((Math.max(cyWorld, Number.isFinite(high) ? high : cyWorld) + LAND_SHADOW_CASTER_RISE) / LAND_SHADOW_HEIGHT_STEP) * LAND_SHADOW_HEIGHT_STEP;
      heldReliefSpan = landShadowReliefStep(rawTop - rawFloor, heldReliefSpan);
      // Hold the light direction across sub-arcminute real-time astronomy ticks so the texel grid
      // stays rock-steady instead of jumping ~0.5 texels every second at large world coordinates.
      if (!heldSun || Math.hypot(sun[0] - heldSun[0], sun[1] - heldSun[1], sun[2] - heldSun[2]) > 0.0012 || (sun[1] > 0.01) !== (heldSun[1] > 0.01)) {
        heldSun = [sun[0], sun[1], sun[2]];
      }
      fitLandShadow(data, camera, groundY, heldSun, resolution, heldRadius, enabled, low, high, heldReliefSpan, tideY);

      // Fit high-resolution near cascade (~4.9 cm/texel) when the camera is within ashore/coastal viewing range.
      const camGroundDist = Number.isFinite(groundY) ? Math.abs((camera?.y ?? 0) - groundY) : 0;
      const nearEnabled = Boolean(enabled && heldSun[1] > 0.01 && camGroundDist < LAND_SHADOW_NEAR_MAX_CAM_DIST);
      if (nearEnabled) {
        const [nLow, nHigh] = groundAt ? landShadowRelief(groundAt, camera, LAND_SHADOW_NEAR_RADIUS) : [groundY, groundY];
        const nFloor = Math.floor(Math.min(cyWorld, Number.isFinite(nLow) ? Math.max(seaFloorY, nLow) : cyWorld) / LAND_SHADOW_HEIGHT_STEP) * LAND_SHADOW_HEIGHT_STEP - 2;
        const nTop = Math.ceil((Math.max(cyWorld, Number.isFinite(nHigh) ? nHigh : cyWorld) + LAND_SHADOW_CASTER_RISE) / LAND_SHADOW_HEIGHT_STEP) * LAND_SHADOW_HEIGHT_STEP;
        heldNearReliefSpan = landShadowReliefStep(nTop - nFloor, heldNearReliefSpan);
        fitLandShadow(nearData, camera, groundY, heldSun, nearResolution, LAND_SHADOW_NEAR_RADIUS, true, nLow, nHigh, heldNearReliefSpan, tideY);
        nearData[26] = 0; // fine near cascade: supports PCSS blocker search
      } else {
        nearData.fill(0);
      }

      device.queue.writeBuffer(farUniform, 0, data);
      device.queue.writeBuffer(nearUniform, 0, nearData);
      device.queue.writeBuffer(uniform, 0, data);
    },
    // `drawCasters(pass)` casts into the near cascade (when active) and the far cascade; `drawCloth(pass)` casts canvas
    // into the near cascade first (reusing the cloth render target) and then the far cascade (preserving far views for sea bake).
    encode(encoder, profiler, drawCasters, drawCloth = null) {
      if (!data[19]) return;
      let nearClothPacked = false;
      if (nearData[19] > 0.5) {
        encoder.copyBufferToBuffer(nearUniform, 0, uniform, 0, 112);
        nearPassDesc.timestampWrites = profiler?.writes('Land near shadows');
        const nearPass = encoder.beginRenderPass(nearPassDesc);
        drawCasters?.(nearPass);
        nearPass.end();
        if (drawCloth) {
          nearClothPacked = castCloth(encoder, profiler, drawCloth, true, false);
        }
        encoder.copyBufferToBuffer(farUniform, 0, uniform, 0, 112);
      }
      passDesc.timestampWrites = profiler?.writes('Land shadows');
      const pass = encoder.beginRenderPass(passDesc);
      drawCasters?.(pass);
      pass.end();
      if (!drawCloth && !clothHeld) return;
      if (castCloth(encoder, profiler, drawCloth, false, nearClothPacked)) clothHeld = Boolean(drawCloth);
    },
    bind(pipe, groupIndex = 1) {
      return device.createBindGroup({
        layout: pipe.getBindGroupLayout(groupIndex),
        entries: [
          { binding: 0, resource: { buffer: farUniform } },
          { binding: 1, resource: solidView },
          { binding: 2, resource: compare },
          { binding: 3, resource: canvasView },
          { binding: 4, resource: transmissionView },
          { binding: 5, resource: linear },
        ],
      });
    },
    destroy() {
      destroyed = true;
      solid.destroy();
      nearSolid.destroy();
      canvas.destroy();
      transmission.destroy();
      packed.destroy();
      nearPackCfg.destroy();
      farPackWithNearCfg.destroy();
      farPackOnlyCfg.destroy();
      uniform.destroy();
      farUniform.destroy();
      nearUniform.destroy();
    },
  };
}
