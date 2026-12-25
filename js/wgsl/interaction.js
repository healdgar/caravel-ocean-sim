import { CELESTIAL_LIGHT_STUB, TIDE_STATE_STUB } from './celestial.js';
import { HULL_DRAFT } from '../hull.js';
import { HULL_PROFILE } from './hull.js';
// Local hull response and spray. Bounded visual approximation, not a fluid solver.
import { FRAME_WGSL, CASCADES, ATMO_CORE_WGSL, NOISE_WGSL } from './common.js';
import { SHADOW_SAMPLE } from './shadows.js';
import { LIQUID_CHUNK_VERTS, LIQUID_CHUNK_WGSL } from './liquid-chunks.js';

export const WAKE_SIZE = 256;
export const SPRAY_COUNT = 4096;
export const SHEET_COUNT = 192;
export const SHEET_CHUNKS_PER_SLOT = 6;
export const SHEET_VERTS = SHEET_CHUNKS_PER_SLOT * LIQUID_CHUNK_VERTS;
// The first 32 contacts launch bow spray; eight aft contacts drive the stern wake.
// Optional trailing 32 records retain separately gated bow modest-contact audio events.
export const CONTACT_COUNT = 40;
export const AUDIO_CONTACT_COUNT = 32;
export const INTERACTION_TYPES = /* wgsl */ `
struct Interaction {
  domain: vec4f,   // world centre xz, extent, texel size
  previous: vec4f, // previous centre xz, dt, reset
  motion: vec4f,   // speed m/s, enabled, wind velocity xz
  phase: vec4f,    // time, frame, hull length scale, precipitation wetting
};
struct Contact { point: vec4f, axis: vec4f, flow: vec4f, state: vec4f };
// Contact: point.w = displacement forcing; axis.w = impact energy;
// state = previous immersion, time since launch, filtered rise velocity, launch serial.
struct Sheet { origin: vec4f, velocity: vec4f, axis: vec4f, tangent: vec4f };
struct Drop { position: vec4f, velocity: vec4f, shape: vec4f };
struct InteractionHull { right: vec4f, up: vec4f, forward: vec4f, size: vec4f, origin: vec4f, rig: vec4f };
`;
// All consumers query the same world-space field, including the buoyancy probe.
export const WAKE_SAMPLE = INTERACTION_TYPES + /* wgsl */ `
fn wakeAt(p: vec2f) -> vec4f {
  if (I.motion.y < 0.5 || I.domain.z <= 1e-3) { return vec4f(0.0); }
  let uv = (p - I.domain.xy) / I.domain.z + 0.5;
  let edge = max(abs(uv.x - 0.5), abs(uv.y - 0.5));
  if (edge >= 0.495) { return vec4f(0.0); }
  return textureSampleLevel(wakeTex, wakeSamp, uv, 0.0) * (1.0 - smoothstep(0.45, 0.495, edge)) * I.motion.y;
}
`;
// Shared consumers (surface, foam and probes) see the sum of both independent
// wake grids. Local emitters continue to use their own WAKE_SAMPLE.
export const FLEET_WAKE_SAMPLE = WAKE_SAMPLE.replace('fn wakeAt(', 'fn firstWakeAt(') + /* wgsl */ `
fn wakeAt(p:vec2f)->vec4f {
  var second=vec4f(0);
  if(I2.motion.y>.5&&I2.domain.z>1e-3){
    let uv=(p-I2.domain.xy)/I2.domain.z+0.5;
    let edge=max(abs(uv.x-.5),abs(uv.y-.5));
    if(edge<.495){second=textureSampleLevel(wakeTex2,wakeSamp,uv,0.0)*(1.0-smoothstep(.45,.495,edge))*I2.motion.y;}
  }
  return firstWakeAt(p)+second;
}
`;
export const INTERACTION_SEA = TIDE_STATE_STUB + /* wgsl */ `
fn interactionDisp(p: vec2f) -> vec3f {
  var d = vec3f(0.0);
  for (var c = 0u; c < ${CASCADES}u; c++) {
    d += textureSampleLevel(seaTex, seaSamp, p * F.cascInvL[c >> 2u][c & 3u], c, 0.0).xyz;
  }
  return d;
}
fn interactionSea(p: vec2f) -> f32 {
  var q = p;
  for (var k = 0; k < 3; k++) { q = p - interactionDisp(q).xz; }
  return seaLevel() + interactionDisp(q).y;
}
fn interactionRandom(n: u32) -> f32 {
  var x = n * 747796405u + 2891336453u;
  x = ((x >> ((x >> 28u) + 4u)) ^ x) * 277803737u;
  return f32((x >> 22u) ^ x) / 4294967296.0;
}
`;

export const WATER_CONTACTS = FRAME_WGSL + INTERACTION_TYPES + HULL_PROFILE + /* wgsl */ `
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var<uniform> I: Interaction;
@group(0) @binding(2) var<uniform> H: InteractionHull;
@group(0) @binding(3) var seaTex: texture_2d_array<f32>;
@group(0) @binding(4) var seaSamp: sampler;
@group(0) @binding(5) var<storage, read_write> contacts: array<Contact>;
` + INTERACTION_SEA + /* wgsl */ `
// Pressure integrates a hull-sized patch; centimetre ripples should not fire a splash.
// The geometric intersection above still follows the full-resolution surface.
fn pressureDisp(p: vec2f) -> vec3f {
  var d=vec3f(0.0);
  for(var c=0u;c<${CASCADES}u;c++){
    let invL=F.cascInvL[c>>2u][c&3u];
    let lod=max(0.0,log2(max(invL*256.0*0.65,0.001)));
    d+=textureSampleLevel(seaTex,seaSamp,p*invL,c,lod).xyz;
  }
  return d;
}
fn pressureSea(p: vec2f) -> f32 {
  var q=p;for(var k=0;k<3;k++){q=p-pressureDisp(q).xz;}
  return seaLevel()+pressureDisp(q).y;
}
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if(i >= ${CONTACT_COUNT}u){return;}
  let aft = i >= 32u;
  let u = select(f32(i % 16u) / 15.0, f32(i % 4u) / 3.0, aft);
  let side = select(-1.0, 1.0, (i >= 16u && i < 32u) || i >= 36u);
  let a = mix(0.28, 0.992, u);
  let z = select(-select(6.4,6.0,H.rig.w>.5) * a, mix(2.0,select(5.25,5.65,H.rig.w>.5),u), aft);
  let deck = modelHullDeck(z,H.rig.w);
  let halfWidth = modelHullWidth(z,0.0,H.rig.w) * H.size.x / 3.6;
  let spine = H.origin.xyz - H.forward.xyz * (z * H.size.y / 12.0);
  let rest = spine + H.right.xyz * side * halfWidth * 0.9;
  var p = rest;
  var level = 0.0;
  var localY = 0.0;
  var width = halfWidth * 0.9;
  for (var j = 0; j < 5; j++) {
    level = interactionSea(p.xz);
    localY = (level - spine.y - H.right.y * side * width) / (max(0.35, H.up.y)*shipY(H.right.w));
    width = modelHullWidth(z,localY,H.rig.w) * H.size.x / 3.6;
    p = spine + H.right.xyz * side * width + H.up.xyz * localY*shipY(H.right.w);
  }
  p.y = level;
  let signedWater = pressureSea(p.xz) - rest.y;
  let old = contacts[i];
  let dt = max(I.previous.z, 0.001);
  let reset = I.previous.w > 0.5 || old.state.y < 0.0001;
  let rise = clamp((signedWater - old.state.x) / dt, -8.0, 8.0);
  let closing = select(mix(old.state.z, rise, 1.0-exp(-dt*18.0)), 0.0, reset);
  let wet = smoothstep(-modelHullDraft(H.rig.w),-modelHullDraft(H.rig.w)*.65,localY) * smoothstep(0.0, 0.08, width) * (1.0 - smoothstep(deck + 0.3, deck + 1.1, localY)) * I.motion.y;
  let speed = max(I.motion.x, 0.0);
  // Gradient of the actual planking, including the fine entry and changing
  // section flare. Splash direction must change with the rebuilt hull.
  let eps=0.04;
  var hw=array<f32,4>(0.0,0.0,0.0,0.0);
  let sz=array<f32,4>(z+eps,z-eps,z,z);
  let sy=array<f32,4>(localY,localY,localY+eps,localY-eps);
  for(var s=0u;s<4u;s++){hw[s]=modelHullWidth(sz[s],sy[s],H.rig.w);}
  let dz=(hw[0]-hw[1])/(2.0*eps)*H.size.x/3.6/(H.size.y/12.0);
  let dy=(hw[2]-hw[3])/(2.0*eps)*H.size.x/3.6/shipY(H.right.w);
  let normal=normalize(H.right.xyz*side+H.forward.xyz*dz-H.up.xyz*dy);
  let outward=normalize(vec3f(normal.x,0.0,normal.z)+H.right.xyz*side*0.12);
  let entry=clamp(dot(outward,H.forward.xyz),0.0,1.0);
  // Relative rise already includes heave, pitch, and motion through the wave.
  // Quadratic impact pressure distinguishes a hard slam from a gentle swell.
  let approach=max(0.0,closing-0.28);
  let hit=wet*min(3.5,approach*approach*.20)*(0.45+0.55*entry)*mix(.55,1.0,u);
  let impact=select(max(hit,old.axis.w*exp(-dt*7.0))*wet,0.0,reset);
  // Continuous stagnation pressure exists on flat water too. The wave-driven
  // impact remains separate, so steady headway does not fire ballistic spray.
  let pressureHead=min(.55,speed*speed/(2.0*9.81)*.85);
  let drive=wet*(pressureHead*(.18+.82*entry)*mix(.5,1.0,u)+impact*.8);
  let age=select(old.state.y+dt,1.0,reset);
  // Re-arm when the face recedes, or on a distinctly stronger subsequent slam.
  let launch=!reset && hit>.12 && age>.28 && (old.state.z<=.3 || (hit>old.axis.w*1.18 && age>.5));
  contacts[i].point = vec4f(p,drive);
  contacts[i].axis = vec4f(outward,impact);
  // Headway peels water outwards; calm water at rest has no constant lateral jet.
  let peel=min(speed*.75,sqrt(2.0*9.81*pressureHead)*(.20+.65*entry))+sqrt(impact)*1.9;
  contacts[i].flow = vec4f(H.forward.xyz*speed*0.8+outward*peel,wet);
  contacts[i].state = vec4f(signedWater,select(age,0.001,launch),closing,select(old.state.w,old.state.w+1.0,launch));
  if(reset){contacts[i].state.w=0.0;}
  // Separately gated modest-contact audio event at the bow entry. Retains peak,
  // time and world position across 8-frame readbacks without coupling ordinary
  // wave-face slaps on a long swell to ballistic spray sheet/droplet eligibility.
  if(!aft && arrayLength(&contacts) > ${CONTACT_COUNT}u + i){
    let slot = ${CONTACT_COUNT}u + i;
    let prev = contacts[slot];
    let bowEntry = i % 16u >= 12u;
    let clock = select(prev.point.w + dt, I.phase.x, I.phase.x > prev.point.w);
    if(reset || !bowEntry){
      contacts[slot] = Contact(vec4f(p, clock), vec4f(0.0), vec4f(0.0, closing, 1.0, 0.0), vec4f(0.0, 0.0, -1.0, -1.0));
    } else {
      let baseline = mix(prev.flow.y, closing, 1.0 - exp(-dt * 1.5));
      let relativeClosing = closing - baseline;
      let effectiveClosing = select(closing, max(closing, relativeClosing + 0.28), wet > 0.35 && relativeClosing > 0.16);
      let slapApproach = max(0.0, effectiveClosing - 0.35);
      let slapHit = wet * min(3.5, slapApproach * slapApproach * 0.42) * (0.45 + 0.55 * entry) * mix(0.55, 1.0, u);
      var mode = prev.flow.x;
      var eventAge = min(10.0, prev.flow.z + dt);
      let inTrough = closing < 0.24 || relativeClosing < -0.05 || slapHit < 0.012;
      var receding = select(0.0, prev.flow.w + dt, inTrough);
      var lastTrough = select(prev.state.z, clock, receding >= 0.06);
      var eventPos = prev.point.xyz;
      var eventTime = prev.point.w;
      var peakStrength = prev.axis.x;
      var peakClosing = prev.axis.y;
      var eventWet = prev.axis.z;
      var slapSerial = prev.axis.w;
      var candPeak = prev.state.x;
      var candClosing = prev.state.y;
      if(mode < 0.5){
        if(eventAge <= 0.20 && wet > 0.25 && slapHit > peakStrength){
          peakStrength = slapHit;
          peakClosing = max(peakClosing, effectiveClosing);
          eventWet = max(eventWet, wet);
        }
        if(receding >= 0.06 && eventAge >= 0.30){
          mode = 1.0;
        }
      } else if(mode < 1.5){
        if(eventAge >= 0.30 && wet > 0.35 && effectiveClosing >= 0.52 && relativeClosing >= 0.18 && slapHit >= 0.045){
          mode = 2.0;
          eventAge = 0.0;
          receding = 0.0;
          candPeak = slapHit;
          candClosing = effectiveClosing;
          eventWet = wet;
          eventPos = p;
          eventTime = clock;
        }
      } else {
        if(slapHit >= candPeak){
          candPeak = slapHit;
          candClosing = max(candClosing, effectiveClosing);
          eventWet = max(eventWet, wet);
          eventPos = p;
          eventTime = clock;
        }
        if(slapHit < candPeak * 0.96 || eventAge >= 0.055 || wet <= 0.25){
          mode = 0.0;
          receding = 0.0;
          peakStrength = candPeak;
          peakClosing = candClosing;
          slapSerial = slapSerial + 1.0;
          eventAge = max(0.0, clock - eventTime);
        }
      }
      contacts[slot] = Contact(
        vec4f(eventPos, eventTime),
        vec4f(peakStrength, peakClosing, eventWet, slapSerial),
        vec4f(mode, baseline, eventAge, receding),
        vec4f(candPeak, candClosing, lastTrough, relativeClosing)
      );
    }
  }
}
`;

export const WAKE_UPDATE = INTERACTION_TYPES + /* wgsl */ `
@group(0) @binding(0) var<uniform> I: Interaction;
@group(0) @binding(1) var<uniform> H: InteractionHull;
@group(0) @binding(2) var prevWake: texture_2d<f32>;
@group(0) @binding(3) var dstWake: texture_storage_2d<rgba16float, write>;
@group(0) @binding(4) var<storage, read> contacts: array<Contact, ${CONTACT_COUNT}>;
@group(0) @binding(5) var<storage, read_write> landings: array<atomic<u32>>;
fn wakeSqr(x: f32) -> f32 { return x * x; }
fn wakeClean1(x: f32) -> f32 {
  let bits = bitcast<u32>(x) & 0x7fffffffu;
  if ((x != x) || !(x == x) || bits >= 0x7f800000u || abs(x) > 1e4) { return 0.0; }
  return x;
}
fn wakeClean4(v: vec4f) -> vec4f {
  return vec4f(wakeClean1(v.x), wakeClean1(v.y), wakeClean1(v.z), wakeClean1(v.w));
}
fn previousCell(q: vec2i) -> vec4f {
  if (any(q < vec2i(1)) || any(q >= vec2i(${WAKE_SIZE - 1})) || I.previous.w > 0.5) { return vec4f(0.0); }
  return wakeClean4(textureLoad(prevWake, q, 0));
}
fn previousFoam(q:vec2f)->vec2f {
  let cell=vec2i(floor(q));let f=fract(q);
  return mix(mix(previousCell(cell).zw,previousCell(cell+vec2i(1,0)).zw,f.x),
    mix(previousCell(cell+vec2i(0,1)).zw,previousCell(cell+vec2i(1,1)).zw,f.x),f.y);
}
// Interpolate the measured waterline rather than switching whole emitters at
// each half-contact. In particular, Victory's aft span ends at 5.65, not 5.25.
fn wakeContact(first:u32,count:u32,u:f32)->Contact {
  let at=clamp(u,0.0,1.0)*f32(count-1u);
  let index=min(u32(floor(at)),count-2u);let t=at-f32(index);
  let a=contacts[first+index];let b=contacts[first+index+1u];
  let axis=mix(a.axis.xyz,b.axis.xyz,t);
  return Contact(mix(a.point,b.point,t),vec4f(axis/max(length(axis),.0001),mix(a.axis.w,b.axis.w,t)),mix(a.flow,b.flow,t),mix(a.state,b.state,t));
}
fn wakeForeU(along:f32)->f32 {
  return clamp((along/max(H.size.y*select(6.4,6.0,H.rig.w>.5)/12.0,.1)-.28)/.712,0.0,1.0);
}
fn wakeAftU(along:f32)->f32 {
  return clamp((-along/max(H.size.y/12.0,.1)-2.0)/(select(5.25,5.65,H.rig.w>.5)-2.0),0.0,1.0);
}
struct WakePressure { shape:vec4f, drift:vec2f };
fn wakePressure(p:vec2f,c:Contact,width:f32)->WakePressure {
  let delta=p-c.point.xz;let r2=dot(delta,delta)/(width*width);
  let outside=dot(delta,c.axis.xz);
  let edge=smoothstep(-.2,.25,outside);
  let tangent=dot(delta,vec2f(-c.axis.z,c.axis.x))/width;
  // Equal-width translated kernels balance each local pressure pair. Moving
  // interpolation and hull clipping still do not constitute volume conservation.
  // Their breadth is resolved by the wake grid, not a separate reflective strip.
  let crest=exp(-wakeSqr((outside-width*.2)/(width*.7))-tangent*tangent);
  let hollow=exp(-wakeSqr((outside-width*1.6)/(width*.7))-tangent*tangent);
  let pulse=exp(-r2*2.0)*(1.0-r2*2.0)*smoothstep(-.1,.2,outside)*c.axis.w;
  let relativeFlow=c.flow.xz-H.forward.xz*max(0.0,I.motion.x)*.8;
  let peel=max(0.0,dot(relativeFlow,c.axis.xz));
  // Entrained white water clings closely to the breaking bow wave & narrow hull shoulder
  // rather than forming an over-broad foam halo around the whole vessel.
  let froth=exp(-wakeSqr((outside-width*.32)/(width*.78))-tangent*tangent*.55)*edge;
  return WakePressure(vec4f(crest*c.point.w,hollow*c.point.w,pulse,froth*c.point.w*peel/max(width,.1)),c.axis.xz*peel*froth*c.flow.w);
}
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) id: vec3u) {
  let q = vec2i(id.xy);
  let deposited = f32(atomicExchange(&landings[id.y * ${WAKE_SIZE}u + id.x], 0u)) / 4096.0;
  if (I.motion.y < 0.5) { textureStore(dstWake, q, vec4f(0.0)); return; }
  let shift = vec2i(round((I.domain.xy - I.previous.xy) / I.domain.w));
  let pq = q + shift;
  var old = wakeClean4(previousCell(pq));
  if (any(old != old)) { old = vec4f(0.0); }
  var neighbours = wakeClean4(previousCell(pq + vec2i(1,0)) + previousCell(pq - vec2i(1,0)) + previousCell(pq + vec2i(0,1)) + previousCell(pq - vec2i(0,1)));
  if (any(neighbours != neighbours)) { neighbours = vec4f(0.0); }
  let lap = neighbours.x - 4.0 * old.x;
  let p = (vec2f(id.xy) + 0.5 - ${WAKE_SIZE / 2}.0) * I.domain.w + I.domain.xy;
  let delta = p - H.origin.xz;
  let along = dot(delta, H.forward.xz);
  let u=wakeForeU(along);let aftU=wakeAftU(along);
  // Resolve the pressure crest in the simulation grid; the removed sub-texel
  // reflective ribbon cannot substitute for this actual surface displacement.
  let width=max(max(.55,H.size.x*.18),I.domain.w*1.5);
  let port=wakePressure(p,wakeContact(0u,16u,u),width);
  let starboard=wakePressure(p,wakeContact(16u,16u,u),width);
  let aftPort=wakePressure(p,wakeContact(32u,4u,aftU),width);
  let aftStarboard=wakePressure(p,wakeContact(36u,4u,aftU),width);
  // Both sides contribute continuously around the stem, without a side-selector seam.
  let pressure=port.shape+starboard.shape+(aftPort.shape+aftStarboard.shape)*.45;
  let source=pressure.x;let hollow=pressure.y;let pulse=pressure.z;
  // Sample the actual aft waterline: bow immersion cannot stand in for a dry stern.
  let sternCentre = (contacts[35].point.xz + contacts[39].point.xz) * 0.5;
  let sternDelta = p-sternCentre;
  let horizontalForward=H.forward.xz/max(length(H.forward.xz),.001);
  let horizontalRight=vec2f(-horizontalForward.y,horizontalForward.x);
  let sternAlong = dot(sternDelta,horizontalForward);
  let sternAcross = dot(sternDelta,horizontalRight);
  let sternLength=max(I.domain.w*1.6,H.size.y*.055);
  let sternWidth=max(I.domain.w*1.15,H.size.x*.23);
  let stern=exp(-wakeSqr(sternAlong/sternLength)-wakeSqr(sternAcross/sternWidth));
  let sternWet = (contacts[35].flow.w + contacts[39].flow.w) * 0.5;
  let forwardSpeed = max(0.0, I.motion.x);
  // A trough at the transom and a recovery crest behind it radiate into the trail.
  // U²/g controls the longitudinal scale; grid/domain bounds keep this local.
  // The non-dispersive propagation below still does not establish a Kelvin angle.
  let recoveryDistance=max(I.domain.w*2.0,min(H.size.y*.35,3.14159265*forwardSpeed*forwardSpeed/9.81));
  let recoveryLength=max(I.domain.w*2.0,recoveryDistance*.6);
  let recoveryWidth=max(I.domain.w*1.5,H.size.x*.5);
  let recovery=exp(-wakeSqr((sternAlong+recoveryDistance)/recoveryLength)-wakeSqr(sternAcross/recoveryWidth));
  let recoveryWeight=sternLength*sternWidth/(recoveryLength*recoveryWidth);
  let headway=smoothstep(.15,1.2,forwardSpeed);
  let sternHead=min(.35,forwardSpeed*forwardSpeed/(2.0*9.81)*.30)*sternWet*headway;
  // Compact alternating pressure lobes shed real waves at the wet quarter.
  // Their mean is zero over the plane; nothing is painted/forced along a long
  // ship-attached trail. Timing is an authored beam-scaled visual approximation,
  // not a propeller jet, calibrated vortex model, or deep-water Kelvin solver.
  let shedLength=max(I.domain.w*2.0,H.size.x*.42);
  let shedWidth=max(I.domain.w*1.5,H.size.x*.20);
  let shedAlong=(sternAlong+sternLength*.6)/shedLength;
  let portR2=shedAlong*shedAlong+wakeSqr((sternAcross+H.size.x*.23)/shedWidth);
  let starboardR2=shedAlong*shedAlong+wakeSqr((sternAcross-H.size.x*.23)/shedWidth);
  let shedding=sin(I.phase.x*sqrt(9.81/max(H.size.x,1.0))*1.1)*((1.0-portR2)*exp(-portR2)-(1.0-starboardR2)*exp(-starboardR2));
  let forcing=(source-hollow)*10.0+pulse*14.0
    +(recovery*recoveryWeight-stern)*sternWet*min(.65,forwardSpeed*forwardSpeed*.035)
    +shedding*sternHead*2.0;
  let dt = I.previous.z;
  // c=2.5 m/s and dx>=0.5 m remain CFL-stable at the host's maximum dt=0.1 s.
  let velocity = clamp((old.y + (6.25 * lap / (I.domain.w * I.domain.w) + forcing - old.x * 0.6) * dt) * exp(-dt * 0.38), -3.0, 3.0);
  let edge = 1.0 - smoothstep(0.43, 0.495, max(abs(p.x - I.domain.x), abs(p.y - I.domain.y)) / I.domain.z);
  let height = clamp(old.x + velocity * dt, -0.7, 1.1) * edge;
  let froude=forwardSpeed/sqrt(9.81*max(H.size.y,1.0));
  // Broad, intermittent entrainment, not a propeller jet. Texture stays in world
  // space, so an old trail follows the travelled track through turns and stops.
  let churn=.72+.28*shedding;
  // A short residence beside a moving bow must aerate before the water has
  // travelled aft. Drive and peel already vanish at rest/on a dry hull; the
  // low-speed gate suppresses creeping without delaying froth until 7 knots.
  // The source rides the actual wet shoulders. Only their retained, separately
  // aged coverage travels aft, where the existing material breaks it into foam.
  // Scale wake entrainment with vessel beam so sleek canoes/dhows leave delicate trails
  // while heavy warships churn proportionate aerated stern wakes without opaque halos.
  let beamWake=clamp(H.size.x/5.2,0.30,1.0);
  let bowFroth=(port.shape.w+starboard.shape.w)*headway*7.5*mix(0.65,1.0,beamWake);
  let aftFroth=(aftPort.shape.w+aftStarboard.shape.w)*.35*.55;
  let foamSource=(source*1.85+aftFroth)*smoothstep(.75,3.8,forwardSpeed)+bowFroth+max(pulse,0.0)*1.1+stern*sternWet*min(2.6,forwardSpeed*.72)*smoothstep(.06,.30,froude)*churn*beamWake;
  let eddy=vec2f(cos(p.y*0.65+I.phase.x*0.5),-cos(p.x*0.65-I.phase.x*0.4))*0.24;
  let peelDrift=port.drift+starboard.drift+(aftPort.drift+aftStarboard.drift)*.45;
  let drift=I.motion.zw*.012+eddy+peelDrift/max(1.0,length(peelDrift)/2.0);
  let transported=previousFoam(vec2f(pq)-drift*dt/I.domain.w);
  let spread=1.0-exp(-dt*0.24/(I.domain.w*I.domain.w));
  let aged=mix(transported,neighbours.zw*0.25,spread)*exp(-dt*vec2f(0.16,0.85));
  let born=1.0-exp(-foamSource*dt);
  let foam=clamp(aged+(vec2f(1.0)-aged)*born+deposited,vec2f(0.0),vec2f(1.0))*edge;
  var outWake = wakeClean4(vec4f(height, velocity * edge, foam));
  if (any(outWake != outWake) || any(abs(outWake) > vec4f(1e4))) { outWake = vec4f(0.0); }
  textureStore(dstWake, q, outWake);
}
`;

export const SHEET_UPDATE = FRAME_WGSL + INTERACTION_TYPES + /* wgsl */ `
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var<uniform> I: Interaction;
@group(0) @binding(2) var seaTex: texture_2d_array<f32>;
@group(0) @binding(3) var seaSamp: sampler;
@group(0) @binding(4) var<storage, read> contacts: array<Contact, ${CONTACT_COUNT}>;
@group(0) @binding(5) var<storage, read_write> sheets: array<Sheet, ${SHEET_COUNT}>;
@group(0) @binding(6) var<storage, read_write> landings:array<atomic<u32>>;
` + INTERACTION_SEA + /* wgsl */ `
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) {
  let i=id.x;
  if(i>=${SHEET_COUNT}u){return;}
  var s=sheets[i]; let dt=I.previous.z;
  if(I.motion.y<0.5 || I.previous.w>0.5){sheets[i].velocity.w=0.0;return;}
  // Slots 0..31: continuous 3D chunky liquid crest blobs tumbling directly out of the bent ocean bow wave
  // along port (0..15) and starboard (16..31) forebody waterline contacts. Uses velocity.w < 0 to signal
  // continuous underway bow-crest mode (keeps WET_DEPOSIT and flat-water tests gated strictly to velocity.w > 0).
  if(i<32u){
    let localIdx=i%16u;
    if(localIdx>=15u){sheets[i].velocity.w=0.0;return;}
    let c0=contacts[i];
    let c1=contacts[i+1u];
    let wet=min(c0.flow.w,c1.flow.w);
    let speed=max(I.motion.x,0.0);
    let headway=smoothstep(1.35,4.2,speed);
    let uFrac=(f32(localIdx)+0.5)/15.0;
    // Focus chunky overturning bow-crest water right along the active bow stem & fore-shoulder
    let bowEnv=smoothstep(0.14,0.48,uFrac)*(1.0-0.15*smoothstep(0.92,1.0,uFrac));
    let drive=0.5*(c0.point.w+c1.point.w);
    let impact=max(c0.axis.w,c1.axis.w);
    let surge=max(0.0,0.5*(c0.state.z+c1.state.z));
    let curlStrength=clamp(wet*headway*bowEnv*(0.30+clamp(speed/5.6,0.0,1.25)*0.65+drive*0.95+impact*0.50+surge*0.24),0.0,1.5);
    if(curlStrength<=0.02){
      sheets[i].velocity.w=0.0;
      return;
    }
    let mid=0.5*(c0.point.xyz+c1.point.xyz);
    let spanVec=c1.point.xyz-c0.point.xyz;
    let spanLen=max(length(spanVec),0.15);
    let tangDir=spanVec/spanLen;
    let outAxis=normalize(c0.axis.xyz+c1.axis.xyz+vec3f(1e-5,0.0,0.0));
    let hullScale=clamp(I.phase.z,0.55,3.2);
    // Physical 3D water-chunk scale & shoulder throw rooted right on top of the bent ocean crest (zero air gap!)
    let chunkScale=clamp((0.10+speed*0.036+drive*0.24+impact*0.16+surge*0.06)*sqrt(hullScale)*mix(0.58,1.18,uFrac),0.08,0.46);
    s.origin=vec4f(mid+vec3f(0.0,-0.02,0.0),I.phase.x);
    s.velocity=vec4f(outAxis*(0.38+speed*0.10)+vec3f(0.0,0.18+chunkScale*0.62,0.0),-curlStrength);
    s.axis=vec4f(outAxis,chunkScale);
    s.tangent=vec4f(tangDir,spanLen*0.56);
    sheets[i]=s;
    return;
  }
  // Slots 32..191: detached crashing 3D liquid-chunk bursts peeling low & heavily off the flared bow!
  s.origin.w+=dt;
  if(s.velocity.w>0.0){
    let t=s.origin.w*0.85;
    let p=s.origin.xyz+s.velocity.xyz*t-vec3f(0.0,4.905*t*t,0.0);
    let landed=t>0.14 && s.velocity.y-9.81*t<0.0 && p.y<interactionSea(p.xz);
    if(s.origin.w>s.velocity.w || landed){
      if(landed){for(var j=-2;j<=2;j++){
        let at=p.xz+s.tangent.xz*f32(j)*s.tangent.w*.6;
        let cell=vec2i(floor((at-I.domain.xy)/I.domain.w+${WAKE_SIZE/2}.0));
        if(all(cell>=vec2i(0)) && all(cell<vec2i(${WAKE_SIZE}))){atomicAdd(&landings[u32(cell.y)*${WAKE_SIZE}u+u32(cell.x)],u32(min(900.0,s.axis.w*280.0)));}
      }
      }
      s.velocity.w=0.0;
    }
  }
  let slotIdx=i-32u;
  let ci=slotIdx/5u;
  let sub=slotIdx%5u;
  let c=contacts[ci];
  let neighbor=contacts[min(ci+1u,(ci/16u)*16u+15u)];
  let speed=max(I.motion.x,0.0);
  let uBow=f32(ci%16u)/15.0;
  let slamFire=(ci%2u==0u) && c.state.y<0.002 && (u32(c.state.w)%5u)==sub && c.axis.w>0.08;
  // Also fire chunky breaking bow-shoulder bursts when cutting briskly into actual oncoming waves
  // (strictly gated by positive wave-rise closing velocity c.state.z so mirror-flat water stays serene!)
  let waveRise=max(c.state.z,neighbor.state.z);
  let waveSliceEnergy=c.flow.w*smoothstep(1.8,5.0,speed)*smoothstep(0.32,0.95,uBow)*smoothstep(0.22,1.15,waveRise)*(0.65+c.point.w*0.95);
  let sliceSeed=interactionRandom(i*1733u+u32(I.phase.y)*4999u);
  let sliceFire=(s.velocity.w<=0.0) && waveSliceEnergy>0.22 && sliceSeed<(1.0-exp(-waveSliceEnergy*3.2*dt));
  if(slamFire || sliceFire){
    let energy=clamp(max(c.axis.w,waveSliceEnergy*1.15),0.0,2.2);
    let hullScale=clamp(I.phase.z,0.6,2.8);
    // Heavy liquid launch: peaks 0.3..1.1 m above the waterline off the bow flare (NEVER floating 5 m into the clouds!)
    let lift=mix(0.78,1.42,uBow)+sqrt(energy)*(1.22+0.24*sqrt(hullScale));
    let outBoost=c.axis.xyz*(0.85+sqrt(energy)*1.38+speed*0.14);
    s.origin=vec4f(mix(c.point.xyz,neighbor.point.xyz,.5)+vec3f(0.0,0.02,0.0),0.001);
    s.velocity=vec4f(c.flow.xyz*0.64+outBoost+vec3f(0.0,lift,0.0),0.48+sqrt(energy)*0.28);
    s.axis=vec4f(c.axis.xyz,energy);
    s.tangent=vec4f(normalize(vec3f(-c.axis.z,0.0,c.axis.x)),clamp(distance(c.point.xyz,neighbor.point.xyz)*1.20,.32,1.15));
  }
  sheets[i]=s;
}
`;

export const SPRAY_UPDATE = FRAME_WGSL + WAKE_SAMPLE + /* wgsl */ `
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var<uniform> I: Interaction;
@group(0) @binding(2) var seaTex: texture_2d_array<f32>;
@group(0) @binding(3) var seaSamp: sampler;
@group(0) @binding(4) var wakeTex: texture_2d<f32>;
@group(0) @binding(5) var wakeSamp: sampler;
@group(0) @binding(6) var<storage, read> contacts: array<Contact, ${CONTACT_COUNT}>;
@group(0) @binding(7) var<storage, read_write> drops: array<Drop, ${SPRAY_COUNT}>;
@group(0) @binding(8) var<storage, read_write> landings: array<atomic<u32>>;
` + INTERACTION_SEA + /* wgsl */ `
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  var d = drops[i];
  let dt = I.previous.z;
  if (I.motion.y < 0.5 || I.previous.w > 0.5) { drops[i].position.w = 0.0; return; }
  if (d.position.w > 0.0) {
    d.position.w -= dt;
    let mist = d.shape.z;
    let drag = 1.0 - exp(-dt * mix(0.35, 2.2, mist));
    d.velocity = vec4f(mix(d.velocity.xyz, vec3f(I.motion.z * 0.5, 0.0, I.motion.w * 0.5), drag), d.velocity.w);
    d.velocity.y -= mix(9.81, 3.0, mist) * dt;
    d.position = vec4f(d.position.xyz + d.velocity.xyz * dt, d.position.w);
    let level = interactionSea(d.position.xz) + wakeAt(d.position.xz + I.domain.xy - I.previous.xy).x;
    if (d.position.y <= level && d.velocity.y < 0.0) {
      let cell = vec2i(floor((d.position.xz - I.domain.xy) / I.domain.w + ${WAKE_SIZE / 2}.0));
      if (all(cell >= vec2i(0)) && all(cell < vec2i(${WAKE_SIZE}))) {
        atomicAdd(&landings[u32(cell.y) * ${WAKE_SIZE}u + u32(cell.x)], select(100u, 24u, mist > 0.5));
      }
      d.position.w = 0.0;
    }
    drops[i] = d;
    return;
  }
  let seed = i * 1399u + u32(I.phase.y) * 7919u;
  let r0 = interactionRandom(seed); let r1 = interactionRandom(seed + 1u); let r2 = interactionRandom(seed + 2u);
  let ci=u32(r0*31.999); let next=min(ci+1u,(ci/16u)*16u+15u);
  let contact=contacts[ci]; let neighbor=contacts[next];
  let speed=max(I.motion.x,0.0);
  let uBow=f32(ci%16u)/15.0;
  let slamEnergy=mix(contact.axis.w,neighbor.axis.w,r2);
  let slamRate=max(0.0,slamEnergy-0.14)*0.45*smoothstep(.04,.18,contact.state.y)*(1.0-smoothstep(.50,.92,contact.state.y));
  // Curling bow-mustache spray peeling off the outer lip when slicing through actual waves
  // (strictly gated by positive wave-rise closing velocity so steady speed on mirror-flat water stays droplet-free!)
  let curlDrive=mix(contact.point.w,neighbor.point.w,r2);
  let curlWet=min(contact.flow.w,neighbor.flow.w);
  let waveRise=max(contact.state.z,neighbor.state.z);
  let curlEnergy=curlWet*smoothstep(2.0,5.2,speed)*smoothstep(0.25,0.92,uBow)*smoothstep(0.20,1.05,waveRise)*(0.45+curlDrive*1.15);
  let curlRate=select(0.0,curlEnergy*0.36,(i%3u)==0u);
  let rate=max(slamRate,curlRate);
  if (rate <= 0.001 || r1 > 1.0 - exp(-rate * dt)) { return; }
  let isCurlEmit = slamRate < curlRate;
  let energy = clamp(max(slamEnergy, curlEnergy * 0.85), 0.0, 2.2);
  // 100% crisp sparkling water droplets & fine splash streaks (zero fuzzy grey mist balls!)
  let mist = 0.0;
  let life = 0.38 + r2 * 0.34;
  let lift = select(0.9+sqrt(energy)*(1.55+r1*1.05), 0.55+sqrt(energy)*(1.05+r1*0.75), isCurlEmit);
  let outPush = contact.axis.xyz * select(0.35+r1*0.45, 0.72+r1*0.82+speed*0.10, isCurlEmit);
  let velocity = contact.flow.xyz * (0.58 + r2 * 0.32) + outPush + vec3f(0.0, lift, 0.0);
  // Fragmenting chunky crests emit crisp sparkling droplets outward off the bow shoulder
  let flight=select(min(.26,contact.state.y*.52), 0.03+r2*0.06, isCurlEmit);
  let p=mix(contact.point.xyz,neighbor.point.xyz,r2)+velocity*flight-vec3f(0,4.905*flight*flight,0)
    +contact.axis.xyz*(select(.12+r1*.20, .28+r1*.42, isCurlEmit))+vec3f(0,.10+r1*.14,0);
  drops[i].position = vec4f(p, life);
  drops[i].velocity = vec4f(velocity, life);
  drops[i].shape = vec4f(0.015 + r0 * 0.030, r2, mist, energy);
}
`;

// Both populations share the ocean's sky/sun illumination and reverse-Z depth buffer.
export const WATER_EFFECTS = FRAME_WGSL + ATMO_CORE_WGSL + NOISE_WGSL + INTERACTION_TYPES + SHADOW_SAMPLE + CELESTIAL_LIGHT_STUB + LIQUID_CHUNK_WGSL + /* wgsl */ `
fn camR()->f32{return RG+F.atmo.y;}
fn sampleTrans(r:f32,mu:f32)->vec3f{return textureSampleLevel(transLUT,effectSamp,transRMuToUV(r,mu),0).rgb;}
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var<uniform> I: Interaction;
@group(0) @binding(2) var<storage, read> sheets: array<Sheet, ${SHEET_COUNT}>;
@group(0) @binding(3) var<storage, read> drops: array<Drop, ${SPRAY_COUNT}>;
@group(0) @binding(4) var envCube: texture_cube<f32>;
@group(0) @binding(5) var effectSamp: sampler;
@group(0) @binding(6) var transLUT: texture_2d<f32>;
@group(0) @binding(7) var<storage,read> sunVis:array<f32,4>;
struct EffectVertex {
  @builtin(position) position: vec4f,
  @location(0) localPos: vec3f,
  @location(1) @interpolate(flat) camLocal: vec3f,
  @location(2) @interpolate(flat) center: vec3f,
  @location(3) @interpolate(flat) axes: vec3f,
  @location(4) @interpolate(flat) dirFoam: vec4f, // outDir.x, outDir.z, foamBias, boil
  @location(5) @interpolate(flat) data: vec4f,    // strength, lifeFrac, seed, tear
};

@vertex fn sheetVS(@builtin(vertex_index) vi: u32, @builtin(instance_index) i: u32) -> EffectVertex {
  let s = sheets[i];
  var o: EffectVertex;
  if (abs(s.velocity.w) <= 0.0001) {
    o.position = vec4f(2, 2, 0, 1); o.localPos = vec3f(0); o.camLocal = vec3f(0); o.center = vec3f(0);
    o.axes = vec3f(1); o.dirFoam = vec4f(0); o.data = vec4f(0);
    return o;
  }
  let chunkIdx = vi / ${LIQUID_CHUNK_VERTS}u;
  let localVi = vi % ${LIQUID_CHUNK_VERTS}u;
  let cSeedU = i * 37u + chunkIdx * 131u + 17u;
  let h0 = liquidChunkHash(cSeedU);
  let h1 = liquidChunkHash(cSeedU + 1u);
  let h2 = liquidChunkHash(cSeedU + 2u);
  let h3 = liquidChunkHash(cSeedU + 3u);
  let h4 = liquidChunkHash(cSeedU + 4u);
  let isCurl = s.velocity.w < 0.0;
  let outDir = normalize(vec3f(s.axis.x, 0.0, s.axis.z) + vec3f(1e-5, 0.0, 0.0));
  let upDir = vec3f(0.0, 1.0, 0.0);
  // Guaranteed right-handed orthonormal frame: cross(orthoTang, upDir) == +outDir!
  let orthoTang = vec3f(outDir.z, 0.0, -outDir.x);
  let hullTang = normalize(s.tangent.xyz + vec3f(0.0, 0.0, 1e-5));
  let sizeTier = select(select(1.08, 0.78, chunkIdx >= 2u), 0.52, chunkIdx >= 4u);

  var center = vec3f(0.0);
  var axes = vec3f(0.24);
  var lifeFrac = 0.5;
  var foamBias = 0.45;
  var strength = 0.0;
  var boil = 0.0;
  var tear = 0.35;

  if (isCurl) {
    // Physical glassy-rolling to frothy-breaking bow shoulder mixture!
    // Early/inner roll (uPhase < 0.45) stays smooth, coherent, glassy mirror-reflective curling water;
    // outer overturning lip (uPhase > 0.48) & brisk wave surge shear into chunky translucent whitewater!
    strength = -s.velocity.w;
    let R = clamp(s.axis.w, 0.10, 0.52);
    let cycleRate = 1.45 + h0 * 0.85;
    let uPhase = fract(s.origin.w * cycleRate + h1 + f32(chunkIdx) * 0.17);
    let env = sin(uPhase * 3.14159265);
    let along = (h2 - 0.5) * s.tangent.w * 2.15;
    // Rooted flush in the bent ocean crest, rolling smoothly outward 0.12..0.82 m
    let outThrow = (0.14 + uPhase * (0.90 + 0.52 * h3)) * R * 1.62;
    let upArc = -0.05 + sin(uPhase * 3.14159265) * R * (0.68 + 0.36 * h4) - uPhase * uPhase * R * 0.32;
    let aftDrift = -uPhase * R * 0.55;
    center = s.origin.xyz + hullTang * (along + aftDrift) + outDir * outThrow + vec3f(0.0, upArc, 0.0);
    let baseR = R * sizeTier * (0.68 + 0.68 * env) * (0.82 + 0.36 * h3) * 1.60;
    // Physical Weber-like breakup: smooth elongated glassy rolling tongue at launch,
    // breaking into chunky irregular froth along the outer overturning ridge & higher wave surge!
    let breakStage = smoothstep(0.30, 0.82, uPhase + select(0.0, 0.18, chunkIdx >= 4u));
    let speedAeration = clamp(strength * 0.65, 0.25, 1.0);
    axes = vec3f(
      baseR * mix(1.88, 1.32, breakStage) * (0.88 + 0.24 * h0),
      baseR * mix(0.56, 0.78, breakStage) * (0.88 + 0.24 * h4),
      baseR * (0.94 + 0.26 * h2)
    );
    lifeFrac = uPhase;
    foamBias = clamp(0.06 + breakStage * 0.80 * speedAeration, 0.0, 0.94);
    boil = uPhase * 3.0 + s.origin.w * 1.3;
    tear = clamp(0.08 + breakStage * 0.78 * speedAeration, 0.08, 0.92);
  } else {
    // Detached wave-impact bursts: launch as coherent glossy water sheets, then shatter mid-arc into chunky froth!
    strength = s.axis.w;
    let life = max(s.velocity.w, 0.01);
    lifeFrac = clamp(s.origin.w / life, 0.0, 1.0);
    let tFlight = s.origin.w * mix(0.76, 1.05, h0);
    let alongSpread = (h1 - 0.5) * s.tangent.w * (1.35 + tFlight * 1.45);
    let outSpread = (h2 - 0.25) * (0.26 + tFlight * 0.60);
    let vSub = s.velocity.xyz * mix(0.84, 1.12, h3) + hullTang * ((h1 - 0.5) * 1.15) + vec3f(0.0, (h4 - 0.45) * 0.50, 0.0);
    let windPush = vec3f(I.motion.z, 0.0, I.motion.w) * (0.06 * tFlight * tFlight);
    center = s.origin.xyz + vSub * tFlight - vec3f(0.0, 4.905 * tFlight * tFlight, 0.0)
      + hullTang * alongSpread + outDir * outSpread + windPush;
    let sizeEnv = smoothstep(0.0, 0.12, lifeFrac) * (1.0 - smoothstep(0.66, 1.0, lifeFrac));
    let baseR = clamp((0.12 + sqrt(strength) * 0.20) * sizeTier * (0.78 + 0.44 * h2), 0.10, 0.52) * (0.70 + 0.30 * sizeEnv);
    axes = vec3f(baseR * (1.28 + 0.30 * h0), baseR * (0.86 + 0.28 * h4), baseR * (1.00 + 0.28 * h3));
    let shatterStage = smoothstep(0.18, 0.72, lifeFrac + select(0.0, 0.16, chunkIdx >= 4u));
    foamBias = clamp(0.12 + shatterStage * 0.80, 0.0, 0.95);
    boil = tFlight * 3.8 + h1 * 4.0;
    tear = clamp(0.12 + shatterStage * 0.82, 0.12, 0.95);
  }

  let cubePos = liquidChunkCubePos(localVi);
  let worldPos = center + orthoTang * (cubePos.x * axes.x) + upDir * (cubePos.y * axes.y) + outDir * (cubePos.z * axes.z);
  let camRel = F.camPos.xyz - center;
  let camLocal = vec3f(dot(camRel, orthoTang), dot(camRel, upDir), dot(camRel, outDir)) / max(axes, vec3f(0.02));

  o.position = F.viewProj * vec4f(worldPos - F.camPos.xyz, 1.0);
  o.localPos = cubePos;
  o.camLocal = camLocal;
  o.center = center;
  o.axes = axes;
  o.dirFoam = vec4f(outDir.x, outDir.z, foamBias, boil);
  o.data = vec4f(strength, lifeFrac, f32(cSeedU % 997u) * 0.13, tear);
  return o;
}
@vertex fn dropVS(@builtin(vertex_index) vi: u32, @builtin(instance_index) i: u32) -> EffectVertex {
  let corners = array<vec2f, 6>(vec2f(-1,-1),vec2f(1,-1),vec2f(1,1),vec2f(-1,-1),vec2f(1,1),vec2f(-1,1));
  let d = drops[i];
  let age = clamp(1.0 - d.position.w / max(0.01, d.velocity.w), 0.0, 1.0);
  let distanceToEye = distance(d.position.xyz, F.camPos.xyz);
  let size = min(d.shape.x * mix(1.15, 0.72, age), distanceToEye * length(F.camUp.xyz) * 2.4 / F.screen.y);
  let uv = corners[vi];
  let right = normalize(F.camRight.xyz); let up = normalize(F.camUp.xyz);
  let projected = vec2f(dot(d.velocity.xyz, right), dot(d.velocity.xyz, up));
  let direction = (projected + vec2f(0.0, 0.001)) / max(length(projected + vec2f(0.0, 0.001)), 0.001);
  let stretch = 1.45 + min(2.6, length(projected) * 0.16);
  let offset = direction * uv.y * stretch + vec2f(direction.y, -direction.x) * uv.x;
  let p = d.position.xyz + (right * offset.x + up * offset.y) * size;
  var o: EffectVertex;
  o.position = F.viewProj * vec4f(p - F.camPos.xyz, 1.0);
  o.localPos = vec3f(uv, 0.0);
  o.camLocal = vec3f(0.0);
  o.center = p;
  o.axes = vec3f(size);
  o.dirFoam = vec4f(0.0);
  o.data = vec4f(select(0.0, smoothstep(0.35, 1.2, distanceToEye), d.position.w > 0.0), age, d.shape.z, d.shape.y);
  return o;
}
fn sprayLight(p: vec3f) -> vec3f {
  let skyUp = textureSampleLevel(envCube, effectSamp, vec3f(0,1,0), 5.0).rgb;
  let skyHemi = skyUp * 0.4 + 0.15 * (
    textureSampleLevel(envCube, effectSamp, vec3f(0.94, 0.34, 0.0), 4.0).rgb +
    textureSampleLevel(envCube, effectSamp, vec3f(-0.94, 0.34, 0.0), 4.0).rgb +
    textureSampleLevel(envCube, effectSamp, vec3f(0.0, 0.34, 0.94), 4.0).rgb +
    textureSampleLevel(envCube, effectSamp, vec3f(0.0, 0.34, -0.94), 4.0).rgb);
  let shadowSample = vesselShadow(p,vec3f(0,1,0));
  let sun = textureSampleLevel(transLUT, effectSamp, transRMuToUV(RG + F.atmo.y, F.sunDir.y), 0.0).rgb * F.sunDir.w * sunVis[0] * step(0.0,F.sunDir.y)*solarShadowVisibility(shadowSample);
  let view = normalize(F.camPos.xyz - p);
  let scatter = pow(max(dot(-view, F.sunDir.xyz), 0.0), 6.0);
  let moon=lunarIlluminance()*sunVis[1]*lunarShadowVisibility(shadowSample);
  return skyHemi * 1.15 + sun * (0.26 + scatter * 0.90)+moon*(.18+.65*pow(max(dot(-view,lunarDirection()),0.0),6.0))+vec3f(.65,.78,1.0)*F.reserved.z*1.5;
}
@fragment fn sheetFS(o: EffectVertex) -> @location(0) vec4f {
  if (o.data.x <= 0.005) { return vec4f(0.0); }
  let dist = distance(o.center, F.camPos.xyz);
  if (dist > 260.0 || dist < 0.25) { return vec4f(0.0); }

  // Ray-march 3D smooth-metaball + 3-octave gyroid liquid chunk volume in local [-1, 1]^3 space!
  let rdLocal = normalize(o.localPos - o.camLocal);
  let hit = liquidChunkRaymarch(o.camLocal, rdLocal, o.data.z, o.data.w, o.dirFoam.w);
  if (hit.cov <= 0.005) { return vec4f(0.0); }

  let outDir = vec3f(o.dirFoam.x, 0.0, o.dirFoam.y);
  let upDir = vec3f(0.0, 1.0, 0.0);
  let orthoTang = vec3f(outDir.z, 0.0, -outDir.x);
  let hitWorld = o.center + orthoTang * (hit.localPos.x * o.axes.x) + upDir * (hit.localPos.y * o.axes.y) + outDir * (hit.localPos.z * o.axes.z);
  let nScaled = hit.localNrm / max(o.axes, vec3f(0.02));
  var N = normalize(orthoTang * nScaled.x + upDir * nScaled.y + outDir * nScaled.z);
  let V = normalize(F.camPos.xyz - hitWorld);
  if (dot(N, V) < 0.0) { N = -N; }
  let NdV = clamp(dot(N, V), 0.0, 1.0);
  let Ld = F.sunDir.xyz;

  // Exact ocean-matched sunset/noon sky hemisphere, Fresnel sky reflection, and crisp wet sun specular glints!
  let skyUp = textureSampleLevel(envCube, effectSamp, vec3f(0.0, 1.0, 0.0), 5.0).rgb;
  let skyHemi = skyUp * 0.4 + 0.15 * (
    textureSampleLevel(envCube, effectSamp, vec3f(0.94, 0.34, 0.0), 4.0).rgb +
    textureSampleLevel(envCube, effectSamp, vec3f(-0.94, 0.34, 0.0), 4.0).rgb +
    textureSampleLevel(envCube, effectSamp, vec3f(0.0, 0.34, 0.94), 4.0).rgb +
    textureSampleLevel(envCube, effectSamp, vec3f(0.0, 0.34, -0.94), 4.0).rgb);
  let shadowSample = vesselShadow(hitWorld, N);
  let sunE = textureSampleLevel(transLUT, effectSamp, transRMuToUV(RG + F.atmo.y, F.sunDir.y), 0.0).rgb * F.sunDir.w * sunVis[0] * step(0.0, Ld.y) * solarShadowVisibility(shadowSample);
  let moonE = lunarIlluminance() * sunVis[1] * step(0.0, lunarDirection().y) * lunarShadowVisibility(shadowSample);

  var R = reflect(-V, N);
  R.y = abs(R.y) * 0.4 + max(R.y, 0.0) * 0.6;
  R = normalize(R);
  let refl = textureSampleLevel(envCube, effectSamp, R, 1.1).rgb;
  let xF = 1.0 - NdV;
  let Fr = 0.02 + 0.98 * (xF * xF * xF * xF * xF);

  let hvRaw = V + Ld;
  let Hv = select(vec3f(0.0, 1.0, 0.0), normalize(hvRaw), length(hvRaw) > 1e-5);
  let NdH = max(dot(N, Hv), 0.0);
  let Fh = 0.02 + 0.98 * pow(1.0 - clamp(dot(V, Hv), 0.0, 1.0), 5.0);
  let spec = sunE * (Fh * pow(NdH, 120.0) * 1.85) * step(0.0, Ld.y);

  // Exact ocean-calibrated Beer-Lambert translucent liquid interior (matched to OCEAN_FS F.sssCol.w scale — zero neon glow!)
  let toSun = pow(clamp(dot(-V, Ld), 0.0, 1.0), 3.2);
  let thinEdge = 1.0 - hit.thickness * 0.65;
  var body = F.waterCol.rgb * (skyHemi * 1.55 + sunE * max(Ld.y, 0.0) * 0.78 + moonE * max(lunarDirection().y, 0.0) * 0.75);
  let sssWeight = clamp(F.sssCol.w, 0.05, 0.35) * (0.14 + 0.75 * toSun) * (0.35 + 0.65 * thinEdge);
  body += F.sssCol.rgb * sunE * sssWeight;
  let liquidCol = body * (1.0 - Fr) + refl * Fr + spec;

  // True glassy-rolling to frothy-chunk mixture: when foamBias is low (< 0.25), water stays pure glossy
  // mirror-reflective translucent liquid; as foamBias rises, turbulent ridges froth crisply with sunlit whitewater!
  let aeration = clamp(o.dirFoam.z, 0.0, 1.0);
  let ridgeFoam = clamp(aeration * 0.76 + max(N.y, 0.0) * 0.18 * aeration + hit.turb * mix(0.14, 0.72, aeration), 0.0, 1.0);
  let foamMask = smoothstep(0.38, 0.78, ridgeFoam) * smoothstep(0.08, 0.34, aeration);
  let foamAlb = vec3f(0.84, 0.88, 0.92) * (0.72 + 0.34 * clamp(hit.turb * 0.75 + 0.5, 0.0, 1.0));
  let foamAmb = skyHemi * 1.0 + skyUp * 0.3;
  let foamAmbN = mix(foamAmb, vec3f(dot(foamAmb, vec3f(0.2126, 0.7152, 0.0722))), 0.82);
  let NdL = max(dot(N, Ld), 0.0);
  let foamLit = foamAlb * ((sunE * (0.12 + 0.42 * NdL + 0.18 * toSun) + moonE * 0.28) * 0.32 + foamAmbN * 1.48);
  let color = mix(liquidCol, foamLit, foamMask * 0.94);

  let lifeFracVal = o.data.y;
  let lifeFade = smoothstep(0.0, 0.14, lifeFracVal) * (1.0 - smoothstep(0.64, 1.0, lifeFracVal));
  let distFade = 1.0 - smoothstep(145.0, 245.0, dist);
  // Soft silhouette + base water-surface melt prevents both bubble outlines AND sharp flat cut-offs on the ocean surface!
  let rimMelt = smoothstep(0.0, 0.36, NdV + foamMask * 0.42);
  let baseMelt = smoothstep(-0.96, -0.34, hit.localPos.y);
  let beerAlpha = 1.0 - exp(-mix(0.42, 2.25, hit.thickness) * mix(0.72, 1.68, foamMask));
  let optDens = clamp(max(beerAlpha, Fr * mix(0.36, 0.62, foamMask) + foamMask * 0.72), 0.18, 0.94);
  let alpha = clamp(hit.cov * rimMelt * baseMelt * optDens * lifeFade * distFade * smoothstep(0.04, 0.28, o.data.x) * I.motion.y, 0.0, 0.94);
  if (alpha <= 0.004) { return vec4f(0.0); }
  return vec4f(color * alpha, alpha);
}
@fragment fn dropFS(o: EffectVertex) -> @location(0) vec4f {
  let r2 = dot(o.localPos.xy, o.localPos.xy);
  if (r2 >= 1.0) { return vec4f(0.0); }
  let alpha = exp(-r2 * 4.8) * (1.0 - smoothstep(0.60, 1.0, r2)) * (1.0 - smoothstep(0.50, 1.0, o.data.y)) * 0.72 * o.data.x * I.motion.y;
  return vec4f(sprayLight(o.center) * alpha, alpha);
}
`;
