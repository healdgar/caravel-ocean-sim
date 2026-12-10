import { CELESTIAL_LIGHT_STUB } from './celestial.js';
import { HULL_DRAFT } from '../hull.js';
import { HULL_PROFILE } from './hull.js';
// Local hull response and spray. Bounded visual approximation, not a fluid solver.
import { FRAME_WGSL, CASCADES, ATMO_CORE_WGSL, NOISE_WGSL } from './common.js';
import { SHADOW_SAMPLE } from './shadows.js';

export const WAKE_SIZE = 256;
export const SPRAY_COUNT = 4096;
export const SHEET_COUNT = 192;
export const SHEET_SEGS_U = 10;
export const SHEET_SEGS_Q = 12;
export const SHEET_VERTS = SHEET_SEGS_U * SHEET_SEGS_Q * 6;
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
export const INTERACTION_SEA = /* wgsl */ `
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
  return interactionDisp(q).y;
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
  return pressureDisp(q).y;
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
  // Entrained white water occupies a broader shoulder than the pressure crest.
  // Its outward e-folding edge is 1.7 widths from the measured planking (about
  // .31 beam at the normal grid resolution); never add a hull-attached ribbon.
  // Keep these foam-only terms separate from the balanced displacement kernels.
  let froth=exp(-wakeSqr((outside-width*.45)/(width*1.25))-tangent*tangent*.4)*edge;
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
  let sternLength=max(I.domain.w*2.0,H.size.y*.065);
  let sternWidth=max(I.domain.w*1.5,H.size.x*.32);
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
  let bowFroth=(port.shape.w+starboard.shape.w)*headway*16.0;
  let aftFroth=(aftPort.shape.w+aftStarboard.shape.w)*.45*.7;
  let foamSource=(source*2.8+aftFroth)*smoothstep(.6,3.5,forwardSpeed)+bowFroth+max(pulse,0.0)*1.4+stern*sternWet*min(4.0,forwardSpeed*.95)*smoothstep(.04,.28,froude)*churn;
  let eddy=vec2f(cos(p.y*0.65+I.phase.x*0.5),-cos(p.x*0.65-I.phase.x*0.4))*0.24;
  let peelDrift=port.drift+starboard.drift+(aftPort.drift+aftStarboard.drift)*.45;
  let drift=I.motion.zw*.012+eddy+peelDrift/max(1.0,length(peelDrift)/2.0);
  let transported=previousFoam(vec2f(pq)-drift*dt/I.domain.w);
  let spread=1.0-exp(-dt*0.28/(I.domain.w*I.domain.w));
  let aged=mix(transported,neighbours.zw*0.25,spread)*exp(-dt*vec2f(0.11,0.8));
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
  // Slots 0..31: continuous 3D curling bow-mustache wave segments anchored seamlessly along port (0..15)
  // and starboard (16..31) forebody waterline contacts. Uses velocity.w < 0 to signal curling-ribbon mode
  // (keeps WET_DEPOSIT gated strictly to detached airborne crash sheets with velocity.w > 0).
  if(i<32u){
    let sideBase=(i/16u)*16u;
    let localIdx=i%16u;
    if(localIdx>=15u){sheets[i].velocity.w=0.0;return;}
    let c0=contacts[i];
    let c1=contacts[i+1u];
    let wet=min(c0.flow.w,c1.flow.w);
    let speed=max(I.motion.x,0.0);
    let headway=smoothstep(0.85,3.2,speed);
    let uFrac=(f32(localIdx)+0.5)/15.0;
    // Bow mustache blooms strongly right off the cutwater stem & forward bow flare, tapering smoothly aft
    let bowEnv=smoothstep(0.08,0.42,uFrac)*(1.0-0.12*smoothstep(0.90,1.0,uFrac));
    let drive=0.5*(c0.point.w+c1.point.w);
    let impact=max(c0.axis.w,c1.axis.w);
    let surge=max(0.0,0.5*(c0.state.z+c1.state.z));
    let curlStrength=clamp(wet*headway*bowEnv*(0.32+clamp(speed/5.8,0.0,1.25)*0.65+drive*1.05+impact*0.55+surge*0.28),0.0,1.7);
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
    // Physical curling tube radius & shoulder throw scale with vessel speed, bow entry, and wave surge
    let curlRadius=clamp((0.15+speed*0.068+drive*0.42+impact*0.28+surge*0.12)*sqrt(hullScale)*mix(0.55,1.22,uFrac),0.12,1.32);
    // origin.xyz = segment center, origin.w = animated phase clock
    // velocity.xyz = outward peel vector * throw, velocity.w = -curlStrength (negative = continuous curling bow wave)
    // axis.xyz = outward hull normal, axis.w = curlRadius
    // tangent.xyz = along-hull unit tangent, tangent.w = half segment span (overlapped slightly for seamless ribbon)
    s.origin=vec4f(mid+vec3f(0.0,-0.04,0.0),I.phase.x);
    s.velocity=vec4f(outAxis*(curlRadius*1.45)+vec3f(0.0,curlRadius*0.92,0.0),-curlStrength);
    s.axis=vec4f(outAxis,curlRadius);
    s.tangent=vec4f(tangDir,spanLen*0.64);
    sheets[i]=s;
    return;
  }
  // Slots 32..191: detached crashing & curling bow splash sheets bursting off the flared planking!
  s.origin.w+=dt;
  if(s.velocity.w>0.0){
    let t=s.origin.w*0.82;
    let p=s.origin.xyz+s.velocity.xyz*t-vec3f(0.0,4.905*t*t,0.0);
    let landed=t>0.18 && s.velocity.y-9.81*t<0.0 && p.y<interactionSea(p.xz);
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
  // Also fire curling/crashing bow shoulder sheets when cutting briskly into actual oncoming waves
  // (strictly gated by positive wave-rise closing velocity c.state.z so mirror-flat water stays serene!)
  let waveRise=max(c.state.z,neighbor.state.z);
  let waveSliceEnergy=c.flow.w*smoothstep(1.8,5.0,speed)*smoothstep(0.32,0.95,uBow)*smoothstep(0.22,1.15,waveRise)*(0.65+c.point.w*0.95);
  let sliceSeed=interactionRandom(i*1733u+u32(I.phase.y)*4999u);
  let sliceFire=(s.velocity.w<=0.0) && waveSliceEnergy>0.22 && sliceSeed<(1.0-exp(-waveSliceEnergy*3.2*dt));
  if(slamFire || sliceFire){
    let energy=max(c.axis.w,waveSliceEnergy*1.15);
    let hullScale=clamp(I.phase.z,0.6,2.8);
    let lift=mix(1.4,2.4,uBow)+sqrt(energy)*(2.8+0.6*sqrt(hullScale));
    let outBoost=c.axis.xyz*(0.8+sqrt(energy)*1.65+speed*0.18);
    s.origin=vec4f(mix(c.point.xyz,neighbor.point.xyz,.5)+vec3f(0.0,0.05,0.0),0.001);
    s.velocity=vec4f(c.flow.xyz*0.85+outBoost+vec3f(0.0,lift,0.0),0.72+sqrt(energy)*0.42);
    s.axis=vec4f(c.axis.xyz,energy);
    s.tangent=vec4f(normalize(vec3f(-c.axis.z,0.0,c.axis.x)),clamp(distance(c.point.xyz,neighbor.point.xyz)*1.55,.42,1.65));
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
  let energy = max(slamEnergy, curlEnergy * 0.85);
  let mist = select(0.0, 1.0, (i % 7u) != 0u);
  let life = mix(0.48+r2*0.32,0.72+r2*0.68,mist);
  let lift = select(1.1+sqrt(energy)*(2.6+r1*1.6), 0.75+sqrt(energy)*(1.5+r1*1.1), isCurlEmit);
  let outPush = contact.axis.xyz * select(0.35+r1*0.45, 0.85+r1*0.95+speed*0.12, isCurlEmit);
  let velocity = contact.flow.xyz * (0.62 + r2 * 0.35) + outPush + vec3f(0.0, lift, 0.0);
  // Fragmenting sheet lips and curling mustache crests emit spray & mist outward off the hull
  let flight=select(min(.38,contact.state.y*.65), 0.04+r2*0.08, isCurlEmit);
  let p=mix(contact.point.xyz,neighbor.point.xyz,r2)+velocity*flight-vec3f(0,4.905*flight*flight,0)
    +contact.axis.xyz*(select(.14+r1*.24, .38+r1*.55, isCurlEmit))+vec3f(0,.16+r1*.18,0);
  drops[i].position = vec4f(p, life);
  drops[i].velocity = vec4f(velocity, life);
  drops[i].shape = vec4f(mix(0.014+r0*0.022,0.24+r0*0.38,mist),r2,mist,energy);
}
`;

// Both populations share the ocean's sky/sun illumination and reverse-Z depth buffer.
export const WATER_EFFECTS = FRAME_WGSL + ATMO_CORE_WGSL + NOISE_WGSL + INTERACTION_TYPES + SHADOW_SAMPLE + CELESTIAL_LIGHT_STUB + /* wgsl */ `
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
struct EffectVertex { @builtin(position) position: vec4f, @location(0) world: vec3f, @location(1) normal: vec3f, @location(2) uv: vec2f, @location(3) data: vec4f };
fn sheetPoint(s: Sheet, u: f32, q: f32) -> vec3f {
  if (s.velocity.w < 0.0) {
    // Continuous 3D curling bow-mustache wave rolling outward from the cutwater planking!
    let strength = -s.velocity.w;
    let R = max(s.axis.w, 0.12);
    let phase = s.origin.w * 4.8 + u * 2.2 + s.origin.x * 0.45 + s.origin.z * 0.35;
    let ripple = (0.5 + 0.5 * sin(phase)) * 0.16 + 0.08 * sin(phase * 2.1 + q * 4.5);
    // Smooth hollow cylindrical curl: rises up the planking (q=0..0.35), arches outward (q=0.35..0.75), plunges down (q=0.75..1.0)!
    let curlAngle = mix(2.35, 3.35, clamp(strength * 0.72, 0.0, 1.0));
    let phi = q * curlAngle;
    let outDist = (1.0 - cos(phi)) * R * (1.08 + ripple * 0.55) + q * R * 0.38;
    let upDist = sin(phi) * R * (0.94 + ripple * 0.45) + (1.0 - q) * R * 0.14 - q * q * R * 0.42;
    // Slight sweep aft as the curling shoulder peels away from the stem
    let aftSweep = -q * q * R * 0.48;
    return s.origin.xyz
      + s.tangent.xyz * (u * s.tangent.w + aftSweep)
      + s.axis.xyz * outDist
      + vec3f(0.0, upDist, 0.0);
  }
  // Detached crashing bow sheet bursting off the flared planking and curling outward at the top lip!
  let t=s.origin.w*(0.30+0.70*q)*(1.0+0.07*sin(u*4.5+s.origin.x*2.0));
  let fan=s.tangent.w*(0.62+q*1.15)*(1.0+t*1.65);
  let arch=(1.0-u*u);
  let lipPhi=smoothstep(0.35,1.0,q)*2.25;
  let lipCurlOut=s.axis.xyz*((1.0-cos(lipPhi))*arch*clamp(s.axis.w,0.2,1.6)*0.42);
  let lipCurlY=(sin(lipPhi)*0.24-smoothstep(0.68,1.0,q)*0.28)*arch*clamp(s.axis.w,0.2,1.6);
  return s.origin.xyz+s.velocity.xyz*t-vec3f(0.0,4.905*t*t-lipCurlY,0.0)+lipCurlOut+s.tangent.xyz*u*fan+vec3f(I.motion.z,0,I.motion.w)*(.10*t*t*q);
}
@vertex fn sheetVS(@builtin(vertex_index) vi: u32, @builtin(instance_index) i: u32) -> EffectVertex {
  let s=sheets[i];
  var o:EffectVertex;
  if(abs(s.velocity.w)<=0.0001){
    o.position=vec4f(2,2,0,1);o.world=vec3f(0);o.normal=vec3f(0,1,0);o.uv=vec2f(0);o.data=vec4f(0);
    return o;
  }
  let corners=array<vec2u,6>(vec2u(0,0),vec2u(1,0),vec2u(1,1),vec2u(0,0),vec2u(1,1),vec2u(0,1));
  let cell=vi/6u; let corner=corners[vi%6u];
  let u=f32(cell/${SHEET_SEGS_Q}u+corner.x)/f32(${SHEET_SEGS_U}u)*2.0-1.0;
  let q=f32(cell%${SHEET_SEGS_Q}u+corner.y)/f32(${SHEET_SEGS_Q}u);
  let p=sheetPoint(s,u,q);
  let a=sheetPoint(s,u+0.02,q)-sheetPoint(s,u-0.02,q);
  let b=sheetPoint(s,u,q+0.02)-sheetPoint(s,u,q-0.02);
  let crossN=cross(a,b);
  let isCurl=s.velocity.w<0.0;
  o.position=F.viewProj*vec4f(p-F.camPos.xyz,1.0);
  o.world=p; o.normal=crossN/max(length(crossN),0.0001); o.uv=vec2f(u*0.5+0.5,q);
  o.data=vec4f(
    select(s.axis.w,-s.velocity.w,isCurl),
    select(s.origin.w/max(s.velocity.w,0.001),0.25,isCurl),
    f32(i),
    select(0.0,1.0,isCurl)
  );
  return o;
}
@vertex fn dropVS(@builtin(vertex_index) vi: u32, @builtin(instance_index) i: u32) -> EffectVertex {
  let corners = array<vec2f, 6>(vec2f(-1,-1),vec2f(1,-1),vec2f(1,1),vec2f(-1,-1),vec2f(1,1),vec2f(-1,1));
  let d = drops[i];
  let age = clamp(1.0 - d.position.w / max(0.01, d.velocity.w), 0.0, 1.0);
  let distanceToEye = distance(d.position.xyz, F.camPos.xyz);
  let size = min(d.shape.x * mix(1.0, 1.0 + age * 2.4, d.shape.z), distanceToEye * length(F.camUp.xyz) * mix(2.2, 70.0, d.shape.z) / F.screen.y);
  let uv = corners[vi];
  let right = normalize(F.camRight.xyz); let up = normalize(F.camUp.xyz);
  let projected = vec2f(dot(d.velocity.xyz, right), dot(d.velocity.xyz, up));
  let direction = (projected + vec2f(0.0, 0.001)) / max(length(projected + vec2f(0.0, 0.001)), 0.001);
  let stretch = mix(1.25 + min(2.2, length(projected) * 0.12), 1.0, d.shape.z);
  let offset = direction * uv.y * stretch + vec2f(direction.y, -direction.x) * uv.x;
  let p = d.position.xyz + (right * offset.x + up * offset.y) * size;
  var o: EffectVertex;
  o.position = F.viewProj * vec4f(p - F.camPos.xyz, 1.0);
  o.world = p; o.normal = vec3f(0,1,0); o.uv = uv;
  o.data = vec4f(select(0.0, smoothstep(0.35, 1.2, distanceToEye), d.position.w > 0.0), age, d.shape.z, d.shape.y);
  return o;
}
fn sprayLight(p: vec3f) -> vec3f {
  let sky = textureSampleLevel(envCube, effectSamp, vec3f(0,1,0), 5.0).rgb;
  let shadowSample = vesselShadow(p,vec3f(0,1,0));
  let sun = textureSampleLevel(transLUT, effectSamp, transRMuToUV(RG + F.atmo.y, F.sunDir.y), 0.0).rgb * F.sunDir.w * sunVis[0] * step(0.0,F.sunDir.y)*solarShadowVisibility(shadowSample);
  let view = normalize(F.camPos.xyz - p);
  let scatter = pow(max(dot(-view, F.sunDir.xyz), 0.0), 8.0);
  let moon=lunarIlluminance()*sunVis[1]*lunarShadowVisibility(shadowSample);
  return sky * 0.92 + sun * (0.20 + scatter * 0.72)+moon*(.16+.65*pow(max(dot(-view,lunarDirection()),0.0),8.0))+vec3f(.65,.78,1.0)*F.reserved.z*1.5;
}
@fragment fn sheetFS(o: EffectVertex) -> @location(0) vec4f {
  if (o.data.x <= 0.005) { return vec4f(0.0); }
  var n = normalize(o.normal + vec3f(0.0, 0.0001, 0.0));
  let view = normalize(F.camPos.xyz - o.world);
  if (dot(n, view) < 0.0) { n = -n; }
  let isCurl = o.data.w > 0.5;
  let reflected = textureSampleLevel(envCube, effectSamp, reflect(-view, n), 1.1).rgb;
  let flowT = select(-o.data.y * 1.8, -F.camPos.w * 2.8, isCurl);
  let noiseA = clamp(0.5 + gnoise(o.uv * vec2f(8.0, 5.5) + vec2f(o.data.z * 1.9, flowT)), 0.0, 1.0);
  let noiseB = clamp(0.5 + gnoise(o.uv * vec2f(17.0, 12.0) + vec2f(-o.data.z * 3.1, flowT * 1.6)), 0.0, 1.0);
  let turb = noiseA * 0.65 + noiseB * 0.35;
  // Dense aerated whitewater foam rolling over the curling lip while keeping lower arch sleek emerald-teal glass!
  let lipStart = select(0.48, 0.44, isCurl);
  let foam = clamp(smoothstep(lipStart, 0.90, o.uv.y + (turb - 0.5) * 0.36) * (0.68 + 0.42 * turb), 0.0, 1.0);
  let fresnel = 0.04 + 0.82 * pow(clamp(1.0 - abs(dot(n, view)), 0.0, 1.0), 4.5);
  let sp = sprayLight(o.world);
  let toSun = pow(clamp(dot(-view, F.sunDir.xyz), 0.0, 1.0), 3.0);
  // Translucent emerald-teal subsurface glow inside the curving bow arch wall
  let emerald = mix(F.waterCol.rgb, vec3f(0.055, 0.34, 0.32), 0.58 + 0.32 * toSun);
  let liquid = emerald * sp * (0.62 + 0.55 * toSun) * (1.0 - fresnel) + reflected * (0.35 + fresnel);
  let foamColor = sp * vec3f(0.92, 0.96, 0.99) * (0.85 + 0.25 * noiseB);
  let color = mix(liquid, foamColor, foam);
  let ends = select(
    smoothstep(0.0, 0.16, o.uv.x) * (1.0 - smoothstep(0.84, 1.0, o.uv.x)),
    smoothstep(0.0, 0.12, o.uv.x) * (1.0 - smoothstep(0.88, 1.0, o.uv.x)),
    isCurl
  );
  let holes = select(
    mix(1.0, smoothstep(0.24, 0.60, turb), smoothstep(0.26, 0.85, o.data.y) * smoothstep(0.25, 0.92, o.uv.y)),
    mix(1.0, smoothstep(0.20, 0.62, turb), smoothstep(0.62, 0.98, o.uv.y)),
    isCurl
  );
  let fade = select(smoothstep(0.0, 0.08, o.data.y) * (1.0 - smoothstep(0.55, 1.0, o.data.y)), 1.0, isCurl);
  let rim = smoothstep(0.0, 0.10, o.uv.y) * (1.0 - smoothstep(0.76 + turb * 0.20, 1.02, o.uv.y));
  let baseAlpha = select(0.36 + foam * 0.52, 0.54 + foam * 0.42, isCurl);
  let alpha = clamp(smoothstep(0.05, 0.34, o.data.x) * ends * rim * holes * fade * baseAlpha * I.motion.y, 0.0, 0.94);
  return vec4f(color * alpha, alpha);
}
@fragment fn dropFS(o: EffectVertex) -> @location(0) vec4f {
  let r2 = dot(o.uv, o.uv);
  let alpha = exp(-r2 * mix(3.4, 2.3, o.data.z)) * (1.0 - smoothstep(0.65, 1.0, r2)) * (1.0 - smoothstep(0.52, 1.0, o.data.y)) * mix(0.42, 0.082, o.data.z) * o.data.x * I.motion.y;
  return vec4f(sprayLight(o.world) * alpha, alpha);
}
`;
