// The snow lying on what it falls on, once for every family (AGENTS.md §3.7). It is part of the rain core
// (js/wgsl/rain-surface.js RAIN_SURFACE_WGSL, after its noise and before rainWetSurface, which lays it under the
// rain), so every material that hands the rain core its surface is snowed on by the same rule, near and far.
//
// The frame carries the pack (js/weather-state.js, stepped in js/main.js followSnow): F.snowDepth, the depth lying at
// 0, 400, 1000 and 2000 m above the sea, and F.snow (x how fresh, 1 new and 0 old; y how wet; z the air at sea level,
// °C; w the snow falling, mm of water an hour). The rule is closed-form, so the far continuum needs no texture:
//  - the height: the pack's own depth there, between its bands, so mountains whiten first and stay white longest;
//  - the pitch: it lies on level and gentle faces and slides from a pitch past about 50°, so walls and cliffs stay dark;
//  - the sky: thin under a dense crown, none under eaves (the rain core's own `sky`);
//  - the wind: scoured from faces into it and drifted into the lee, unevenly;
//  - the sea: none below its still surface, thinning up through the swash;
//  - the way: a way trodden (the rain core's `holds` above 1) is packed thin and grey to slush in a thaw;
//  - what pokes through: a thin cover is patchy over tufts and stones, and a far pixel takes the share covered.
export const SNOW_SURFACE_WGSL = /* wgsl */ `
struct SnowCover { cover:f32, depth:f32, albedo:vec3f, roughness:f32, wet:f32 };
// The depth lying at a height, m, between the pack's bands.
fn snowDepthAt(height:f32)->f32 {
  let d=snowLying();
  if(height<=400.0){return mix(d.x,d.y,clamp(height/400.0,0.0,1.0));}
  if(height<=1000.0){return mix(d.y,d.z,(height-400.0)/600.0);}
  return mix(d.z,d.w,clamp((height-1000.0)/1000.0,0.0,1.0));
}
// The drift's unevenness at a place, 0 … 1: the same for the ground and for what stands on it.
fn snowDrift(xz:vec2f)->f32 { return rainNoise(xz*0.11,29u)*0.6+rainNoise(xz*0.37,31u)*0.4; }
// How far a place stands clear of the sea, 0 … 1: snow lies on nothing under the still sea and thins up through the
// swash to half a metre above it, so a seabed seen through shallow water is never white.
fn snowAboveSea(height:f32)->f32 { return smoothstep(0.1,0.6,height-snowSeaCeiling()); }
// The depth lying on open level ground at a point, m: what buries a blade (js/wgsl/meadow-blades.js sow) or the foot
// of a stalk standing in it.
fn snowGroundDepth(ground:vec3f)->f32 { return snowDepthAt(ground.y)*snowAboveSea(ground.y)*max(0.0,1.0+0.9*(snowDrift(ground.xz)-0.5)); }
// The share of a sward about a point that the winter has cured to straw, 0 … 1: where snow lies at its foot, what
// stands out of it is dead above it. Every meadow family cures its blades by this (near, field and far alike).
fn snowCured(ground:vec3f)->f32 { return smoothstep(0.004,0.04,snowGroundDepth(ground)); }
// The snow on one surface: n its normal, world where it is, foot the metres a pixel spans there, sky the share of the
// sky it sees, trodden how far it is a way people and wheels pack (0 none … 1 a street). stand < 0 for a surface the
// snow lies on (ground, roof, deck, rock); otherwise the metres a thin thing (a blade, a leaf, a coat) stands over the
// ground, buried below the depth lying there and above it holding only the share 'catches' of what is fresh or frozen
// on its upper faces.
fn snowOn(n:vec3f,world:vec3f,foot:f32,sky:f32,trodden:f32,stand:f32,catches:f32)->SnowCover {
  var out=SnowCover(0.0,0.0,vec3f(0.0),0.0,0.0);
  let lying=snowLying();
  if(max(max(lying.x,lying.y),max(lying.z,lying.w))<=0.0005){return out;}
  let state=snowSurfaceState();
  let airHere=state.z-0.0065*world.y;
  let open=smoothstep(0.05,0.55,sky);
  let packed=clamp(trodden,0.0,1.0);
  if(stand<0.0){
    let wind=F.windP[0];
    let towards=wind.xy/max(length(wind.xy),1e-4);
    let lee=dot(n.xz,towards)*clamp(wind.z/12.0,0.0,1.0);
    let drift=rainNoise(world.xz*0.11,29u)*0.6+mix(0.5,rainNoise(world.xz*0.37,31u),1.0-smoothstep(0.45,1.6,foot))*0.4;
    let sastrugi=rainNoise(vec2f(dot(world.xz,towards)*0.08,dot(world.xz,vec2f(-towards.y,towards.x))*0.32),37u);
    let cragRib=rainNoise(world.xz*0.022+vec2f(world.y*0.036,-world.y*0.028),43u);
    let gullyTrap=rainNoise(world.xz*0.058+vec2f(-world.y*0.024,world.y*0.019),47u);
    let windScour=max(0.0,-lee)*0.19;
    let leeTrap=max(0.0,lee)*0.13;
    let slopeHold=smoothstep(0.71,0.92,n.y+(drift-0.5)*0.17+(sastrugi-0.5)*0.08+(cragRib-0.5)*0.22+(gullyTrap-0.5)*0.12-windScour+leeTrap);
    let depth=snowDepthAt(world.y)*snowAboveSea(world.y)*slopeHold*open*max(0.0,1.0+1.6*lee+0.9*(drift-0.5))*(1.0-0.75*packed);
    if(depth<=0.0){return out;}
    let tufts=mix(0.5,rainNoise(world.xz*3.1,37u)*0.7+rainNoise(world.xz*9.0,41u)*0.3,1.0-smoothstep(0.08,0.6,foot));
    out.depth=depth;
    // Physical repose-angle shedding & wind scouring: rock crags steeper than ~34° and windward ridges shear bare dark
    // basalt/granite ribs straight through deep alpine/subpolar snowpacks, leaving wind-sculpted drifts in leeward gullies.
    out.cover=smoothstep(0.004+0.05*tufts,0.03+0.09*tufts,depth)*slopeHold;
  } else {
    let ground=snowGroundDepth(world-vec3f(0.0,stand,0.0))*open;
    let buried=select(0.0,1.0-smoothstep(0.8*ground,ground,stand),ground>0.003);
    let held=catches*smoothstep(0.5,0.9,n.y)*open*max(clamp(state.x,0.0,1.0),0.5*smoothstep(-1.0,-8.0,airHere));
    out.depth=ground;
    out.cover=max(buried,held*smoothstep(0.004,0.03,snowDepthAt(world.y)));
    if(out.cover<=0.0){return out;}
  }
  // New snow white with cool sky-blue crystalline scatter, old snow greying; wet where the pack holds water or thaws.
  let thaw=smoothstep(-0.5,1.5,airHere);
  let wet=clamp(max(state.y,0.6*thaw),0.0,1.0);
  let snow=mix(vec3f(0.62,0.65,0.69),vec3f(0.88,0.92,0.97),clamp(state.x,0.0,1.0))*(1.0-0.28*wet);
  out.albedo=mix(snow,vec3f(0.3,0.285,0.26),packed*mix(0.35,0.8,thaw));
  out.roughness=mix(0.74,0.4,max(wet,0.5*packed));
  out.wet=wet*out.cover;
  return out;
}
`;
