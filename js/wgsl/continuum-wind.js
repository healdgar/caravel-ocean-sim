// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// The one cut's WIND pose kind (js/wgsl/continuum-kinds.js): bodies the wind moves, trees (js/forest-continuum.js) and
// grass (js/meadow-grass.js). Every point reads the atlas's wind stream, one word whose meaning is its body's:
//   a tree      bends by the bones of its skeleton (CONTINUUM_WIND_BONES at most, baked from its wood and leaves by
//               scripts/prepare-forest-continuum.mjs): the word names the two bones that carry the point and the first's
//               share (packContinuumWindBones), the phase its leaf flutters at, how far along its leaf from the foot it
//               lies and whether it is a leaf. Its family's pass steps each skeleton's bones as damped springs driven by
//               the wind's pressure on their wood and leaves (js/wgsl/forest-continuum.js), and a body pushed by a blast,
//               a passing ball or hull, or a walker steps a skeleton of its own; a point goes where its bones take it.
//               Its far body is carried by the same bones, so the whole tree, near and far, leans as one.
//   a sward     bends by its blades (packContinuumWind): the word is its sway weight (how far it bends at full gust, from
//               its height, how far along its stalk it stands and how supple it is) | its plant's phase << 16 (unorm16
//               each). A blade leans downwind, curls across it with the gusts' eddies, and drops as it leans so it never
//               stretches; its far body leans with it.
// A body may also stand draped over the ground, felled at a hinge, or wounded.
//
// Pose data, three vec4f an instance and a fourth for a draped one, written by its family's own pass each frame:
//   [0] DRAPED  [gust phase (radians), gust strength (metres of the type's own at full weight), the gust's share (0
//               to 1) over the body, form]
//       other   [where its skeleton for the wind's lane it stands in begins in the pose buffer (CONTINUUM_WIND_SKELETON
//               vec4f), where its own begins (-1: none), its own's share (0 to 1), form (CONTINUUM_WIND_FORM)]; a
//               skeleton below 0: it stands still.
//   [1] the form's own:
//       DRAPED   the ground's height (the type's metres, from its position) under the four corners of its type's square
//                (low.xz to low.xz + span): low x low z, high x low z, low x high z, high x high z; each point is lifted
//                by the ground under it.
//       FELLED   [hinge height, bearing, angle, 0]: whatever stands above the hinge turned about it by `angle` (radians)
//                so that up goes toward `bearing` (radians in the type's frame, from +x toward +z). It does not sway.
//       WOUNDED  [height, bearing, severity (0 to 1), 0]: a gouge on the side the ball came from (bearing), its wood
//                pressed in (continuumWindWound; a material reads the same to show the raw wood).
//   [2] DRAPED: push, a displacement at full weight (the type's metres, in its frame), 0 for none; and in w the gust's
//       wave number along the wind (radians a metre of the scene's frame): a body wide enough to span the gust fronts,
//       as a meadow's patch is, sees them roll across it downwind, and its neighbours see the same fronts. Otherwise 0.
//   [3] DRAPED only: the share of its plants standing at the four corners (as [1]'s): where the cover thins toward a
//       path, a beach or a bank, a plant stands mix(0.4, 1, share) of its height.
// A skeleton, in the pose buffer: [how far its pivots have moved at most, 2 sin(half the largest turn of any bone),
// the farthest pivot from the type's origin, 0] (what bounds where any point of the body can go: continuumWindReach),
// then two vec4f a bone: the unit quaternion turning it from rest, and [where the turn leaves the origin, 0], in the
// type's frame.
import { CONTINUUM_KIND, CONTINUUM_HEADER, CONTINUUM_TYPE, CONTINUUM_STREAMS } from '../continuum-format.js';
import { defineContinuumKind } from './continuum-kinds.js';

export const CONTINUUM_WIND_FORM = Object.freeze({ STANDING: 0, DRAPED: 1, FELLED: 2, WOUNDED: 3, BUOYANT: 4, SWIM: 5 });
// The pose data an instance of the kind takes, in vec4f; a draped one takes one more, swim takes two.
export const CONTINUUM_WIND_POSE = 3;
export const CONTINUUM_WIND_DRAPED_POSE = 4;
export const CONTINUUM_WIND_SWIM_POSE = 2;
// Bones a skeleton holds at most, and its block in the pose buffer: its reach, then two vec4f a bone.
export const CONTINUUM_WIND_BONES = 32;
// How much of a leafy crown's cover a bare one's twigs keep, and the cut error (the type's metres) over which a tree's
// cut drops its twigs: the forest packs' bakes keep all of a tree's twigs to 1.2 cm and nearly none past 7 cm (half at
// about 3 cm; scripts/measure-forest-twig-cut.mjs). Past that their cover passes to the leaves they bore, each keeping
// as much as keeps the crown CONTINUUM_CROWN_BARE of its leafy cover (js/wgsl/continuum-cut.js continuumThinnedShare).
export const CONTINUUM_CROWN_BARE = 0.3;
export const CONTINUUM_TWIG_CUT = Object.freeze([0.012, 0.07]);
export const CONTINUUM_WIND_SKELETON = 1 + 2 * CONTINUUM_WIND_BONES;
// How far a leaf's tip flutters at most, in metres of the world.
export const CONTINUUM_WIND_FLUTTER = 0.032;
const windUnit = (v, bits) => Math.max(0, Math.min((1 << bits) - 1, Math.round(Math.max(0, Math.min(1, v)) * ((1 << bits) - 1))));
// A sward's wind word: sway weight and its plant's phase, each in 0..1.
export function packContinuumWind(weight, phase) {
  return (windUnit(weight, 16) | (windUnit(phase - Math.floor(phase), 16) << 16)) >>> 0;
}
// A tree's wind word: bone0 | bone1 << 5 | bone0's share << 10 (8 bits) | phase << 18 (6 bits) | how far along its leaf
// from the foot << 24 (7 bits) | leaf << 31.
export function packContinuumWindBones({ bone0, bone1 = bone0, weight0 = 1, phase = 0, along = 0, leaf = false }) {
  if (!(bone0 >= 0 && bone0 < CONTINUUM_WIND_BONES && bone1 >= 0 && bone1 < CONTINUUM_WIND_BONES)) throw Error(`No bone ${bone0} or ${bone1} in a skeleton`);
  return (bone0 | (bone1 << 5) | (windUnit(weight0, 8) << 10) | (windUnit(phase - Math.floor(phase), 6) << 18) | (windUnit(along, 7) << 24) | ((leaf ? 1 : 0) << 31)) >>> 0;
}

defineContinuumKind(CONTINUUM_KIND.WIND, {
  name: 'Wind',
  errorScale: true,
  wgsl: () => {
    const wind = CONTINUUM_STREAMS.find((s) => s.name === 'wind'), F = CONTINUUM_WIND_FORM;
    return /* wgsl */`
// A tree's leaves in their season (js/forest-phenology.js), from the clocks its family's stand pass writes in its
// record's spare: y its spring clock (0 at budburst, 1 in full leaf) and its autumn clock (0 as its leaves start to
// fall, 1 bare), f16 each, 0 for a tree always in leaf; z its turned colour (square-rooted) and the share of its crown
// it keeps through the winter. Each leaf has its lot among its tree's leaves, 0 … 1: the lowest come out first and
// fall last; one a card (bits 0-23 of its word, the same on every point of it and on the coarser cards made of it).
const CONTINUUM_LEAF_YOUNG=vec3f(0.13,0.20,0.035);
const CONTINUUM_LEAF_BROWN=vec3f(0.13,0.08,0.04);
// The brightness of the leaf green the colours of a season are given against: a leaf keeps its own against it.
const CONTINUUM_LEAF_LUMA=0.09;
struct ContinuumLeafSeason { on:bool, turned:f32, young:f32, brown:f32 };
fn continuumLeafLot(record:ContinuumRecord,word:u32)->f32 { return f32(continuumHash((word&0x00ffffffu)^(record.tag.z*0x9e3779b9u))&65535u)/65535.0; }
fn continuumLeafSeason(record:ContinuumRecord,lot:f32)->ContinuumLeafSeason {
  var out=ContinuumLeafSeason(true,0.0,0.0,0.0);
  if(record.spare.y==0u||lot<unpack4x8unorm(record.spare.z).w){return out;}
  let clock=unpack2x16float(record.spare.y);
  // It falls over the autumn clock's 0.15 … 1, the highest lots first; it turns over the weeks before, browns last.
  let fall=0.15+0.85*(1.0-lot);
  out.on=lot<clock.x&&clock.y<fall;
  out.turned=smoothstep(fall-0.6,fall-0.25,clock.y);
  out.brown=smoothstep(fall-0.22,fall,clock.y);
  out.young=1.0-clamp((clock.x-lot)/1.2,0.0,1.0);
  return out;
}
// A whole crown's season, for what draws a tree whole (its far body, its card): the share of its leaves on, how far
// they have turned, how young and how brown.
fn continuumCrownSeason(record:ContinuumRecord)->ContinuumLeafSeason {
  var out=ContinuumLeafSeason(true,0.0,0.0,0.0);
  if(record.spare.y==0u){return out;}
  let clock=unpack2x16float(record.spare.y);let kept=unpack4x8unorm(record.spare.z).w;let turning=1.0-kept;
  let on=max(kept,min(clamp(clock.x,0.0,1.0),clamp(1.0-(clock.y-0.15)/0.85,0.0,1.0)));
  out.on=on>0.0;
  out.turned=smoothstep(-0.45,0.4,clock.y)*turning;
  out.brown=smoothstep(0.0,0.9,clock.y)*0.6*turning;
  out.young=select(0.0,1.0-clamp(0.5*clock.x/1.2,0.0,1.0),clock.x>0.0)*turning;
  return out;
}
fn continuumCrownOn(record:ContinuumRecord)->f32 {
  if(record.spare.y==0u){return 1.0;}
  let clock=unpack2x16float(record.spare.y);
  return max(unpack4x8unorm(record.spare.z).w,min(clamp(clock.x,0.0,1.0),clamp(1.0-(clock.y-0.15)/0.85,0.0,1.0)));
}
// The colour a leaf (or a crown) of its season is drawn toward, and how far (w): young leaves pale, turned ones their
// autumn's, browning as they come to fall. It is a colour for a leaf of CONTINUUM_LEAF_LUMA's brightness.
fn continuumLeafSeasonColour(record:ContinuumRecord,s:ContinuumLeafSeason)->vec4f {
  let autumn=unpack4x8unorm(record.spare.z).rgb;
  let turned=mix(autumn*autumn,CONTINUUM_LEAF_BROWN,s.brown);
  return select(vec4f(turned,s.turned),vec4f(CONTINUUM_LEAF_YOUNG,0.7*s.young),s.young>s.turned);
}
// A leaf's own colour in its season: the season's colour as bright against a leaf green as its own is.
fn continuumLeafInSeason(own:vec3f,season:vec4f)->vec3f {
  let luma=dot(own,vec3f(0.2126,0.7152,0.0722));
  return mix(own,season.rgb*clamp(luma/CONTINUUM_LEAF_LUMA,0.3,2.5),clamp(season.w,0.0,1.0));
}
// The share of its own cover an out-of-season leaf keeps for the twigs its cut has dropped: none where the cut still
// draws them, and where it draws none as much as keeps the crown CONTINUUM_CROWN_BARE of its leafy cover, as its far
// body's does.
const CONTINUUM_CROWN_BARE=${CONTINUUM_CROWN_BARE};
const CONTINUUM_TWIG_CUT=vec2f(${CONTINUUM_TWIG_CUT[0]},${CONTINUUM_TWIG_CUT[1]});
fn continuumCrownTwigs(record:ContinuumRecord)->f32 {
  let model=continuumTypeOf(record);
  let error=continuumView.scene.x*length(record.place.xyz-continuumEye())/max(continuumFocal()*continuumScale(record),1e-4);
  return continuumThinnedShare(model,CONTINUUM_CROWN_BARE)*smoothstep(CONTINUUM_TWIG_CUT.x,CONTINUUM_TWIG_CUT.y,error);
}
// A cluster point's leaf lot, read from its wind word.
fn continuumLeafLotAt(record:ContinuumRecord,vertex:u32)->f32 { return continuumLeafLot(record,continuumStreamWord(${CONTINUUM_HEADER.wind}u,${wind.bit}u,${wind.words}u,vertex,0u)); }
struct ContinuumWindCarried { position:vec3f, normal:vec3f };
fn continuumWindFall(v:vec3f,bearing:f32,angle:f32)->vec3f {
  let b=vec2f(cos(bearing),sin(bearing));let s=sin(angle);let c=cos(angle);
  let along=v.x*b.x+v.z*b.y;let reach=along*c+v.y*s;
  return vec3f(v.x-b.x*along+b.x*reach,v.y*c-along*s,v.z-b.y*along+b.y*reach);
}
// Where a point of a draped instance lies across its type's square, 0 to 1 each way.
fn continuumWindAcross(record:ContinuumRecord,at:vec2f)->vec2f {
  let model=continuumTypeOf(record);
  let low=vec2f(continuumTypeF(model,${CONTINUUM_TYPE.low}u),continuumTypeF(model,${CONTINUUM_TYPE.low + 2}u));
  return clamp((at-low)/max(continuumTypeF(model,${CONTINUUM_TYPE.span}u),1e-4),vec2f(0.0),vec2f(1.0));
}
fn continuumWindCorners(h:vec4f,f:vec2f)->f32 { return mix(mix(h.x,h.y,f.x),mix(h.z,h.w,f.x),f.y); }
// The ground under a point of a draped instance, from the four corners its pose holds.
fn continuumWindDrape(record:ContinuumRecord,data:u32,at:vec2f)->f32 { return continuumWindCorners(continuumPoses[data+1u],continuumWindAcross(record,at)); }
// How deep a wound marks a point of a wounded instance, 0 to 1 (0 for any other form): along the trunk about the
// height it was struck at, on the side the ball came from, the trunk alone.
fn continuumWindWound(data:u32,position:vec3f,normal:vec3f)->f32 {
  if(abs(continuumPoses[data].w-${F.WOUNDED}.0)>0.5){return 0.0;}
  let w=continuumPoses[data+1u];
  let along=abs(position.y-w.x)/(0.6+0.6*w.z);
  if(along>=1.0){return 0.0;}
  let facing=smoothstep(-0.6,0.5,-dot(normal.xz,vec2f(cos(w.y),sin(w.y))));
  return (1.0-along*along)*facing*(1.0-smoothstep(0.9,1.25,length(position.xz)));
}
// A point and its normal carried by bone b of the skeleton beginning at 'skeleton'.
fn continuumWindBone(skeleton:u32,b:u32,p:ContinuumWindCarried)->ContinuumWindCarried {
  let at=skeleton+1u+b*2u;let q=continuumPoses[at];
  return ContinuumWindCarried(continuumQuat(q,p.position)+continuumPoses[at+1u].xyz,continuumQuat(q,p.normal));
}
// By the two bones its word names, in their shares.
fn continuumWindSkin(skeleton:u32,word:u32,p:ContinuumWindCarried)->ContinuumWindCarried {
  let b0=word&31u;let b1=(word>>5u)&31u;let w0=f32((word>>10u)&255u)/255.0;
  var out=continuumWindBone(skeleton,b0,p);
  if(b1!=b0&&w0<0.998){let other=continuumWindBone(skeleton,b1,p);out=ContinuumWindCarried(mix(other.position,out.position,w0),mix(other.normal,out.normal,w0));}
  return out;
}
// How far the bones of a skeleton can carry any point of a sphere (the type's metres): a bone turns a point about its
// pivot, so it moves by as far as the pivot has, and by its turn times how far it lies from the pivot.
fn continuumWindReach(skeleton:u32,s:vec4f)->f32 { let h=continuumPoses[skeleton];return h.x+h.y*(length(s.xyz)+s.w+h.z); }
// A leaf twists and flutters about its petiole as light air sheds eddies off it: brisk torsional roll + tip pitch
// flutter that catches sunlit sparkles even in a gentle breeze while the heavy wooden branch behind it stays calm.
fn continuumWindFlutter(record:ContinuumRecord,word:u32,p:ContinuumWindCarried)->ContinuumWindCarried {
  // Petiole flutter amplitude is 3.2 cm (< 0.4 px beyond 70 m); skip 4x trig + normal basis work on distant trees.
  let camRel=record.place.xyz+continuumShift()-F.camPos.xyz;
  let distFade=1.0-smoothstep(48.0,76.0,length(camRel));
  if(distFade<=0.001){return p;}
  let along=f32((word>>24u)&127u)/127.0;
  let speed=max(F.windP[0].z,0.0);
  let ramp=clamp((speed-2.5)/15.5,0.0,1.0);
  let swing=smoothstep(0.15,2.2,speed)*mix(0.30,1.0,ramp)*distFade;
  let phase=f32((word>>18u)&63u)/63.0*6.2831853+f32(record.tag.z&1023u)*0.0061;
  let rate=(6.8+5.6*fract(phase*0.3183))*mix(0.48,1.28,ramp);
  let at=F.camPos.w*rate+phase;
  let pitch=sin(at)+0.36*sin(at*2.13+1.1);
  let twist=cos(at*1.37+0.7)+0.44*sin(at*2.59+1.9);
  let reach=swing*${CONTINUUM_WIND_FLUTTER}/max(record.place.w,0.85);
  let side=normalize(cross(p.normal,select(vec3f(0.0,1.0,0.0),vec3f(1.0,0.0,0.0),abs(p.normal.y)>0.9)));
  let mid=cross(side,p.normal);
  let twistAng=twist*swing*(0.24+0.46*along);
  let ct=cos(twistAng);let st=sin(twistAng);
  let twistedN=normalize(p.normal*ct+side*st+mid*(pitch*swing*0.16*along));
  return ContinuumWindCarried(p.position+p.normal*(reach*along*0.62*pitch)+side*(reach*(0.20+0.52*along)*twist),twistedN);
}
// A point of a tree: its leaf fluttered, then carried by its bones, by its lane's skeleton and its own in their shares;
// its wood pinned at the foot, where the trunk stands in the ground.
fn continuumWindBones(record:ContinuumRecord,data:u32,word:u32,p:ContinuumPosed)->ContinuumPosed {
  var out=p;
  let bones=continuumPoses[data];
  if(bones.x<0.0){return out;}
  let leaf=(word>>31u)!=0u;
  var rest=ContinuumWindCarried(p.position,p.normal);
  if(leaf){rest=continuumWindFlutter(record,word,rest);}
  var carried=continuumWindSkin(u32(bones.x),word,rest);
  if(bones.y>=0.0&&bones.z>0.0){
    let own=continuumWindSkin(u32(bones.y),word,rest);
    carried=ContinuumWindCarried(mix(carried.position,own.position,bones.z),mix(carried.normal,own.normal,bones.z));
  }
  let pin=select(smoothstep(0.08,0.38,p.position.y),1.0,leaf);
  out.position=mix(rest.position,carried.position,pin);
  out.normal=normalize(mix(rest.normal,carried.normal,pin));
  return out;
}
// The eddies the gusts roll along: a blade curls across the wind by this, -1 to 1.
fn continuumWindCurl(at:vec2f,downwind:vec2f,speed:f32)->f32 {
  let t=F.camPos.w;let u=dot(at,downwind)-t*max(speed,0.8)*1.05;let v=dot(at,vec2f(-downwind.y,downwind.x));
  return sin(v*1.38+u*0.42)*cos(u*1.12-v*0.54+t*1.35);
}
// A point of a draped sward: stood as tall as its plants stand where the cover thins, its supple tops pressed down a
// little as the gust packet passes, quivering briskly blade-by-blade in light air and leaning into sweeping travelling
// gust waves as the wind freshens, dropped along an arc so blades never stretch, and lifted onto the ground under it.
// How a point of a sward stands and leans in the wind: 'position' its type's metres at rest, 'along' how far along its
// stalk it stands (0: a top, bending as the tops do), 'sway' its weight (0 to 1 of the sward's full sway) and 'plant'
// its plant's phase. stand and press scale its height; moved is how far it leans (its patch's frame), drop how far its
// point comes down as it bends. A sward's vertices are posed by it, and so is every texel of its cell cards
// (js/wgsl/continuum-cards.js), which carry no vertex: one wind bends both.
struct ContinuumWindLean { moved:vec3f, drop:f32, stand:f32, press:f32 };
fn continuumWindLean(record:ContinuumRecord,data:u32,along:f32,sway:f32,plant:f32,position:vec3f)->ContinuumWindLean {
  var out:ContinuumWindLean;
  out.moved=vec3f(0.0);out.drop=0.0;
  let gust=continuumPoses[data];let push=continuumPoses[data+2u];
  let across=continuumWindAcross(record,position.xz);
  let stand=mix(0.4,1.0,continuumWindCorners(continuumPoses[data+3u],across));
  let flexAlong=select(clamp(along*1.26,0.0,1.12),1.0,along==0.0);
  let rawSpeed=max(F.windP[0].z,0.0);
  let gustCalm=smoothstep(0.6,9.5,rawSpeed);
  let press=1.0-0.14*gust.z*gustCalm*smoothstep(0.15,0.80,flexAlong);
  out.stand=stand;out.press=press;
  let height=max(position.y,0.0)*stand*press;
  let weight=sway*stand;
  if(weight>0.0){
    let t=F.camPos.w;
    let downwind=select(vec2f(0.82,0.57),normalize(F.windP[0].xy),dot(F.windP[0].xy,F.windP[0].xy)>0.0004);
    let sideDir=vec2f(-downwind.y,downwind.x);
    let at=continuumPlace(record,position).xz;
    let front=gust.x-push.w*dot(at,downwind);
    let stretch=continuumStretch(record);
    let qScale=1.0/max(stretch.x,1.0);
    // Light slender blades quiver briskly around their equilibrium lean (3..6 Hz per-plant tremor + cross-wind shiver),
    // visible even in a gentle breeze while macro gust rollers build smoothly only as real wind pressure grows.
    let qRate=5.8+3.6*fract(plant*0.3183099)+clamp(rawSpeed,0.0,16.0)*0.24;
    let qEnv=smoothstep(0.15,2.4,rawSpeed)*mix(0.48,1.0,clamp(rawSpeed/9.5,0.0,1.0))*select(1.0,0.0,stretch.x>1.5);
    let qAlong=sin(t*qRate+plant+dot(at,downwind)*2.9)+0.42*sin(t*(qRate*1.73)+plant*2.3);
    let qCross=cos(t*(qRate*1.19)+plant*1.7+dot(at,sideDir)*3.4);
    let qReach=0.042*qScale*qEnv*(0.55+0.45*gust.z)*smoothstep(0.12,0.85,flexAlong);
    let bend=gust.y*(0.62+0.38*sin(t*1.1+front))+qReach*qAlong;
    let curl=continuumWindCurl(at,downwind,rawSpeed)*(0.10+0.22*gust.z*gustCalm);
    let leanVec=normalize(downwind+sideDir*curl)*bend+sideDir*(qReach*0.72*qCross);
    let toward=continuumQuat(vec4f(-record.turn.xyz,record.turn.w),vec3f(leanVec.x,0.0,leanVec.y));
    let flex=select(smoothstep(0.04,0.75,along),1.0,along==0.0);
    let moved=toward*weight+push.xyz*weight*flex;
    out.moved=vec3f(moved.x,0.0,moved.z);
    // The blade bends along an arc: as far as it leans, its point comes down (its lean and height scaled by the
    // patch's stretch, which the kind's points are posed before).
    let leaning=clamp(length(moved.xz*stretch.xz)/max(height*stretch.y,0.055),0.0,0.78);
    out.drop=height*(1.0-sqrt(max(0.25,1.0-leaning*leaning)))*smoothstep(0.08,0.65,flexAlong);
  }
  return out;
}
fn continuumWindSward(record:ContinuumRecord,data:u32,vertex:u32,word:u32,p:ContinuumPosed)->ContinuumPosed {
  var out=p;
  // How far along its stalk a point stands; a far body's points carry none and bend as the tops they stand for.
  var along=0.0;
  if(vertex!=CONTINUUM_NO_VERTEX){along=f32(continuumPointAt(continuumTypeOf(record),vertex).high&255u)/255.0;}
  let lean=continuumWindLean(record,data,along,f32(word&65535u)/65535.0,f32(word>>16u)/65535.0*6.2831853,p.position);
  out.position.y=p.position.y*lean.stand*lean.press;
  out.position+=lean.moved;
  out.position.y-=lean.drop;
  out.position.y+=continuumWindDrape(record,data,p.position.xz);
  return out;
}
// Rigid SO(3) rotation of vector v from upright +Y toward horizontal unit direction dir by angle radians.
// Preserves 100% of 3D cross-section & gas-bladder thickness and rotates 3D normals cleanly without flattening.
fn continuumBuoyantRot(v:vec3f,dir:vec2f,angle:f32)->vec3f {
  let c=cos(angle);let s=sin(angle);
  let alongD=v.x*dir.x+v.z*dir.y;
  let newAlong=alongD*c+v.y*s;
  let newY=v.y*c-alongD*s;
  return vec3f(v.x+dir.x*(newAlong-alongD),newY,v.z+dir.y*(newAlong-alongD));
}
// Buoyant submerged marine flora (kelp, gas-bladdered seaweed, seagrass, sea fans) AND Downeast Maine /
// Bay of Fundy intertidal rockweed (Ascophyllum nodosum & Fucus vesiculosus clinging to waterline rocks):
//   - Separates each vertex into its 3D medial centerline cRest = p - n * rOff and rigid 3D shell offset n * rOff
//     (using organ_id: 0=holdfast, 1=stipe, 2=3D gas bladder vesicle, 3=blade) so bending along the water surface
//     or draping onto granite ledges ROTATES 3D bladders and stems cleanly instead of pancaking them into 2D sheets!
fn continuumWindBuoyant(record:ContinuumRecord,data:u32,vertex:u32,word:u32,p:ContinuumPosed)->ContinuumPosed {
  var out=p;
  let model=continuumTypeOf(record);
  var along=0.55;
  var organ=3u;
  if(vertex!=CONTINUUM_NO_VERTEX){
    let hi=continuumPointAt(model,vertex).high;
    along=f32(hi&255u)/255.0;
    organ=(hi>>8u)&7u;
  }
  let rOff=select(select(select(0.005,0.013,organ==2u),0.0,organ==0u),0.0,vertex==CONTINUUM_NO_VERTEX);
  let shellOff=p.normal*rOff;
  let cRest=p.position-shellOff;
  let sway=f32(word&65535u)/65535.0;
  let plant=f32(word>>16u)/65535.0*6.2831853;
  let ceilInfo=continuumPoses[data];      // x=waterCeilingLocal, y=waveSlopeLocalX, z=waveSlopeLocalZ, w=BUOYANT
  let dh=continuumPoses[data+1u];         // 4-corner rock/seabed drape heights
  let push=continuumPoses[data+2u];       // xz=orbital surge local, w>=0 subtidal phase / w<0 intertidal rockweed
  let stream=continuumPoses[data+3u];     // xy=unit stream dir local, z=scaleY/scaleXZ, w=canopySlack
  let stretch=continuumStretch(record);
  let flex=smoothstep(0.03,0.72,along);
  let t=F.camPos.w;
  let isIntertidal=push.w<0.0;
  let ph=abs(push.w);
  let ripple=vec2f(sin(t*1.45+plant+cRest.y*1.5+ph),cos(t*1.12+plant*1.7+cRest.y*1.1))*0.048*sway*flex/max(stretch.x,0.35);
  let movedXZ=push.xz*(sway*flex)+ripple;
  let hRest=max(cRest.y,0.0);
  let leaning=clamp(length(movedXZ*stretch.xz)/max(hRest*stretch.y,0.08),0.0,0.84);
  let drop=hRest*(1.0-sqrt(max(0.18,1.0-leaning*leaning)))*flex;
  var cPos=vec3f(cRest.x+movedXZ.x,cRest.y-drop+continuumWindDrape(record,data,cRest.xz),cRest.z+movedXZ.y);
  let surgeLen=length(movedXZ);
  let surgeDir=select(stream.xy,movedXZ/max(surgeLen,1e-4),surgeLen>1e-4);
  var nRot=continuumBuoyantRot(p.normal,surgeDir,asin(leaning)*0.55*flex);
  // 3D volume-preserving buoyant surface bend: bends the centerline smoothly beneath the tilted wave skin
  // while rigidly rotating 3D gas bladders, stems, and normals so nothing ever pancakes into a 2D sheet!
  let ceilY=ceilInfo.x+ceilInfo.y*cPos.x+ceilInfo.z*cPos.z-rOff*1.15;
  let softZone=0.28/max(stretch.y,0.22);
  let rawOver=cPos.y-(ceilY-softZone);
  if(rawOver>0.0){
    let fold=(rawOver*rawOver)/(rawOver+softZone);
    let deltaXZ=stream.xy*(fold*stream.z);
    cPos.x+=deltaXZ.x;
    cPos.z+=deltaXZ.y;
    let ceilAt=ceilInfo.x+ceilInfo.y*cPos.x+ceilInfo.z*cPos.z-rOff*1.15;
    let bendT=clamp(fold/max(softZone,0.05),0.0,1.0);
    // Natural 3D vertical staggering across overlapping floating fronds so canopies form a plush 3D mat below the surface.
    let layerOff=(0.055*(1.0-along)+0.032*(0.5+0.5*sin(plant*2.7+cRest.x*4.1-cRest.z*3.3)))/max(stretch.y,0.25);
    cPos.y=ceilAt-softZone+(rawOver*softZone)/(rawOver+softZone)-0.030*fold-layerOff*bendT;
    let waveSlopeS=ceilInfo.y*stream.x+ceilInfo.z*stream.y;
    let maxBend=1.46-atan(clamp(waveSlopeS,-0.45,0.45));
    let bendAng=maxBend*(rawOver/(rawOver+softZone*0.85));
    nRot=continuumBuoyantRot(nRot,stream.xy,bendAng);
  }
  let nrmFloat=normalize(nRot);
  let posFloat=cPos+nrmFloat*rOff;
  if(!isIntertidal){
    out.position=posFloat;
    out.normal=nrmFloat;
    return out;
  }
  // Intertidal granite-ledge receding-tide combing & gravity drape with full 3D gas-bladder volume preservation:
  //   - Receding water combs fronds downslope along downDir while rigidly rotating each 3D bladder and strap onto
  //     the granite slope so wet rockweed bladders remain plump 3D ellipsoids resting on the stone (never flat 2D).
  //   - When waves or high tide flood over the ledge (submerge -> 1), air bladders buoyantly lift into posFloat!
  let spanLocal=max(continuumTypeF(model,${CONTINUUM_TYPE.span}u),0.15);
  let rockGrad=vec2f(0.5*(dh.y-dh.x+dh.w-dh.z),0.5*(dh.z-dh.x+dh.w-dh.y))/spanLocal;
  let gradWorld=rockGrad*(stretch.y/max(stretch.x,0.12));
  let gMag=length(gradWorld);
  let localDown=select(stream.xy,-gradWorld/max(gMag,1e-4),gMag>0.06);
  let downDir=normalize(stream.xy*0.62+localDown*(0.38*smoothstep(0.04,0.22,gMag))+vec2f(1e-5,0.0));
  let acrossDir=vec2f(-downDir.y,downDir.x);
  let alongDown=dot(cRest.xz,downDir);
  let acrossVal=dot(cRest.xz,acrossDir);
  let combW=smoothstep(0.04,0.68,along);
  let combedAcross=acrossVal*mix(0.62,0.24,combW)+sin(plant+along*2.8)*(0.055*combW);
  let downRun=(hRest*stream.z)/sqrt(1.0+gMag*gMag);
  let combedDown=max(alongDown,0.0)*0.68+max(-alongDown,0.0)*0.58+downRun*0.88;
  let drapeXZ=downDir*combedDown+acrossDir*combedAcross;
  let holdfastSeat=smoothstep(0.0,0.16,along);
  let matThick=(0.014+0.058*holdfastSeat*(1.0-0.42*smoothstep(0.45,1.0,along)))/max(stretch.y,0.25);
  let drapeGround=min(dot(rockGrad,drapeXZ),continuumWindDrape(record,data,drapeXZ));
  let cDrapeY=drapeGround+matThick+rOff*1.05+max(cRest.y,0.0)*0.045;
  let drapeAng=(1.48+atan(clamp(gMag,0.0,1.2))*0.55)*smoothstep(0.02,0.38,along);
  let nrmDrape=normalize(continuumBuoyantRot(p.normal,downDir,drapeAng));
  let posDrape=vec3f(drapeXZ.x,cDrapeY,drapeXZ.y)+nrmDrape*rOff;
  let ceilDrape=ceilInfo.x+ceilInfo.y*drapeXZ.x+ceilInfo.z*drapeXZ.y;
  let wetCover=(ceilDrape-cDrapeY)*stretch.y;
  let submerge=smoothstep(-0.04,0.34,wetCover);
  out.position=mix(posDrape,posFloat,submerge);
  out.normal=normalize(mix(nrmDrape,nrmFloat,submerge));
  return out;
}
// Articulated shallow-water marine fauna (fish swimming S-wave, crustacean metachronal scuttle & claw/antenna sway,
// and mollusk twin-valve gape + clam mantle pulse) sharing the one continuum cut without per-instance bone palettes!
//   pose[data+0] (swimA): x=phase (rad), y=amplitude, z=waveFreq (fish) / surgePhase (crustacean) / gapeRad (mollusk), w=SWIM (5)
//   pose[data+1] (swimB): x=turnCurv (fish) / sidewaysFlag (crustacean), y=rollBank, z=mode (0=fish,1=crustacean,2=mollusk), w=reachPad
fn continuumWindSwim(record:ContinuumRecord,data:u32,vertex:u32,word:u32,p:ContinuumPosed)->ContinuumPosed {
  var out=p;
  let model=continuumTypeOf(record);
  var along=clamp(0.5-p.position.z*2.2,0.0,1.0);
  var organ=0u;
  if(vertex!=CONTINUUM_NO_VERTEX){
    let hi=continuumPointAt(model,vertex).high;
    along=f32(hi&255u)/255.0;
    organ=(hi>>8u)&7u;
  }
  let flex=f32(word&65535u)/65535.0;
  let limbPh=f32(word>>16u)/65535.0*6.2831853;
  let swimA=continuumPoses[data];
  let swimB=continuumPoses[data+1u];
  let mode=swimB.z;
  if(mode<0.5){
    // Mode 0: Carangiform / subcarangiform fish swimming S-wave + body-length-scaled turn curvature + pectoral sculling
    let ph=swimA.x-along*swimA.z;
    let waveX=swimA.y*flex*sin(ph)+swimB.x*along*along;
    let yawAng=clamp(swimA.y*flex*4.2*cos(ph)+swimB.x*along*2.0,-0.45,0.45);
    let cy=cos(yawAng);let sy=sin(yawAng);
    var pos=vec3f(p.position.x+waveX,p.position.y,p.position.z);
    var nrm=vec3f(p.normal.x*cy+p.normal.z*sy,p.normal.y,-p.normal.x*sy+p.normal.z*cy);
    if(organ==2u||organ==3u){
      // Independent paired pectoral fin rowing flutter (metric amplitude proportional to small reef/coastal fish)
      let pSide=select(1.0,-1.0,organ==2u);
      let pBeat=sin(swimA.x*1.12+limbPh);
      pos.z+=pBeat*0.008*flex;
      pos.y+=cos(swimA.x*1.12+limbPh)*0.005*flex;
      pos.x+=pSide*(0.004*pBeat*flex);
    }
    let bank=clamp(swimB.y,-0.45,0.45);
    if(abs(bank)>0.002){
      let cb=cos(bank);let sb=sin(bank);
      pos=vec3f(pos.x*cb-pos.y*sb,pos.x*sb+pos.y*cb,pos.z);
      nrm=vec3f(nrm.x*cb-nrm.y*sb,nrm.x*sb+nrm.y*cb,nrm.z);
    }
    out.position=pos;
    out.normal=normalize(nrm);
    return out;
  }
  if(mode<1.5){
    // Mode 1: Benthic crustacean (lobster forward walk / crab sideways scuttle) + defensive claw & antenna motion
    var pos=p.position;
    if(organ==2u||organ==3u){
      let cyc=swimA.x+limbPh;
      let lift=max(0.0,sin(cyc))*0.018*flex*swimA.y;
      let sweep=cos(cyc)*0.024*flex*swimA.y;
      let sideways=swimB.x>0.5;
      pos.y+=lift;
      pos.x+=select(sweep*0.30,sweep,sideways);
      pos.z+=select(sweep,sweep*0.25,sideways);
    }else if(organ==5u){
      // Claws gently sway/open defensively; whip antennae stream in underwater surge
      let sw=sin(swimA.z+limbPh+along*2.1);
      let sw2=cos(swimA.z*0.83+limbPh);
      pos.x+=sw*0.018*flex;
      pos.y+=sw2*0.012*flex;
    }else if(organ==1u){
      pos.y+=sin(swimA.z*0.9)*0.006*flex;
    }
    out.position=pos;
    return out;
  }
  // Mode 2: Watertight bivalve & mollusk gentle hinge breathing (weighted smoothly by flex so central mantle never tears!)
  var pos=p.position;
  var nrm=p.normal;
  let gape=clamp(swimA.z,0.0,0.22)*flex;
  if((organ==2u||organ==3u)&&gape>0.0005){
    let sgn=select(1.0,-1.0,organ==2u);
    let ang=sgn*gape;
    let cg=cos(ang);let sg=sin(ang);
    let dy=pos.y-0.015;
    pos=vec3f(pos.x*cg+dy*sg,0.015-pos.x*sg+dy*cg,pos.z);
    nrm=vec3f(nrm.x*cg+nrm.y*sg,-nrm.x*sg+nrm.y*cg,nrm.z);
  }else if(organ==5u){
    let pulse=sin(swimA.x+pos.z*22.0)*0.004*flex;
    pos.y+=pulse;
    pos.x+=cos(swimA.x*0.7+pos.z*16.0)*0.003*flex;
  }
  out.position=pos;
  out.normal=normalize(nrm);
  return out;
}
fn continuumWindPose(record:ContinuumRecord,data:u32,part:u32,vertex:u32,p:ContinuumPosed)->ContinuumPosed {
  let form=u32(round(continuumPoses[data].w));let held=continuumPoses[data+1u];
  let word=continuumStreamWord(${CONTINUUM_HEADER.wind}u,${wind.bit}u,${wind.words}u,vertex,0u);
  if(form==${F.DRAPED}u){return continuumWindSward(record,data,vertex,word,p);}
  if(form==${F.BUOYANT}u){return continuumWindBuoyant(record,data,vertex,word,p);}
  if(form==${F.SWIM}u){return continuumWindSwim(record,data,vertex,word,p);}
  var out=p;
  // A leaf of its clusters out of season is not there (its far body's crown thins as a whole, by its material).
  if((word>>31u)!=0u&&record.spare.y!=0u&&vertex<continuumType(continuumTypeOf(record),${CONTINUUM_TYPE.chainVertices}u)){
    if(!continuumLeafSeason(record,continuumLeafLot(record,word)).on){
      // Where the cut has dropped the twigs it hung on, it stands for them, as thin a cover as they keep.
      let twigs=continuumCrownTwigs(record);
      if(twigs<=1e-4){out.hidden=true;return out;}
      out.thinned=twigs;
    }
  }
  if(form==${F.FELLED}u){
    if(held.x<=0.0||p.position.y>held.x){let hinge=vec3f(0.0,max(held.x,0.0),0.0);out.position=hinge+continuumWindFall(p.position-hinge,held.y,held.z);out.normal=continuumWindFall(p.normal,held.y,held.z);}
    return out;
  }
  if(form==${F.WOUNDED}u){out.position-=p.normal*continuumWindWound(data,p.position,p.normal)*(0.03+0.09*held.z);}
  return continuumWindBones(record,data,word,out);
}
fn continuumWindSphere(record:ContinuumRecord,data:u32,part:u32,sphere:vec4f)->vec4f {
  let gust=continuumPoses[data];let form=u32(round(gust.w));let held=continuumPoses[data+1u];
  var s=sphere;
  if(form==${F.DRAPED}u){
    let at=continuumWindDrape(record,data,s.xz);
    s=vec4f(s.x,s.y+at,s.z,s.w+max(max(abs(held.x-at),abs(held.y-at)),max(abs(held.z-at),abs(held.w-at))));
    // Its tips lean by its gust and flutter (a tenth of it at most) and its push.
    return vec4f(s.xyz,s.w+abs(gust.y)*1.1+length(continuumPoses[data+2u].xyz));
  }
  if(form==${F.BUOYANT}u){
    let at=continuumWindDrape(record,data,s.xz);
    let slack=max(continuumPoses[data+3u].w,0.25);
    s=vec4f(s.x,s.y+at,s.z,s.w+max(max(abs(held.x-at),abs(held.y-at)),max(abs(held.z-at),abs(held.w-at))));
    return vec4f(s.xyz,s.w+length(continuumPoses[data+2u].xyz)+slack);
  }
  if(form==${F.SWIM}u){
    return vec4f(s.xyz,s.w+max(held.w,0.06));
  }
  if(form==${F.FELLED}u){
    if(part!=CONTINUUM_WHOLE){
      // The whole of a felled body is its type's sphere and its record's reach; a part above the hinge falls with it,
      // and one across it lies between where it stood and where it fell.
      let hinge=vec3f(0.0,max(held.x,0.0),0.0);let fallen=hinge+continuumWindFall(s.xyz-hinge,held.y,held.z);
      if(held.x<=0.0||s.y-s.w>held.x){s=vec4f(fallen,s.w);}
      else if(s.y+s.w>held.x){s=vec4f((s.xyz+fallen)*0.5,s.w+0.5*length(fallen-s.xyz));}
    }
    return s;
  }
  // As far as its bones can carry it, and its leaves flutter.
  if(gust.x<0.0){return s;}
  var reach=continuumWindReach(u32(gust.x),s);
  if(gust.y>=0.0&&gust.z>0.0){reach=max(reach,continuumWindReach(u32(gust.y),s));}
  return vec4f(s.xyz,s.w+reach+${(CONTINUUM_WIND_FLUTTER * 1.6).toFixed(4)}/max(record.place.w,0.85));
}
// Perspective foreshortening of vertical relief on a draped surface: at grazing views (sinT -> 1) 100% of vertical
// relief faces the eye; looking straight down (cosT -> 1) only slender edge width faces the eye so coarse/2D layers
// take over cleanly without any family-specific branch inside continuum-cut.js.
fn continuumWindErrorScale(record:ContinuumRecord,data:u32,toEye:vec3f)->f32 {
  let form=u32(round(continuumPoses[data].w));
  if(form!=${F.DRAPED}u){return 1.0;}
  let model=continuumTypeOf(record);
  let stretch=continuumStretch(record);
  let dh=continuumPoses[data+1u]*stretch.y;
  let patchSpan=max(continuumTypeF(model,${CONTINUUM_TYPE.span}u)*max(stretch.x,1e-3),1e-3);
  let faceN=continuumQuat(record.turn,normalize(vec3f(-0.5*(dh.y-dh.x+dh.w-dh.z)/patchSpan,1.0,-0.5*(dh.z-dh.x+dh.w-dh.y)/patchSpan)));
  let cosT=abs(dot(toEye,faceN));
  let sinT=sqrt(max(1.0-cosT*cosT,0.0));
  let grazingRelief=sinT*(1.0-0.35*cosT);
  let angleErr=sqrt(0.0064*cosT*cosT+grazingRelief*grazingRelief);
  let reliefScale=clamp(stretch.y*record.place.w/max(continuumScale(record),1e-3),0.01,1.0);
  return max(angleErr*reliefScale,0.02);
}
`;
  },
});
