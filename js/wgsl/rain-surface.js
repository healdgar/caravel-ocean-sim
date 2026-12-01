import { RAIN_WEATHER_STUB, SNOW_WEATHER_STUB } from './celestial.js';
import { SNOW_SURFACE_WGSL } from './snow-surface.js';

// What rain does to what it falls on, once for every family (AGENTS.md §3.7). Each material hands the core its own
// albedo, roughness and normal, its footprint on screen, how porous it is, how much of the sky it sees and how much
// standing water it can hold. The frame carries what the weather has left (F.weather, stepped by js/weather-state.js):
// x the film on every surface the rain reaches (0 dry, 1 running wet), y the standing water on the level (0 none, 1 the
// ground's hollows brimming), z the rain falling on surfaces now, as water (snow and hail bring almost none).
// Porous stuff (soil, plaster, timber, thatch, cloth, bark) drinks the water first and darkens; a film forms on it
// only once it is soaked, and at once on what drinks nothing (glass, glazed tile, iron, waxy leaves).
export const RAIN_SURFACE_WGSL = RAIN_WEATHER_STUB + '\n' + SNOW_WEATHER_STUB + /* wgsl */ `
struct RainWet { albedo:vec3f, roughness:f32, normal:vec3f, wet:f32, pool:f32, snow:f32 };
fn rainHash(c:vec2i,salt:u32)->u32 {
  var h=(bitcast<u32>(c.x)*0x8da6b343u)^(bitcast<u32>(c.y)*0xd8163841u)^(salt*0xcb1ab31fu);
  h^=h>>16u;h*=0x7feb352du;h^=h>>15u;h*=0x846ca68bu;h^=h>>16u;
  return h;
}
fn rainUnit(h:u32)->f32 { return f32(h>>8u)/16777216.0; }
fn rainNoise(p:vec2f,salt:u32)->f32 {
  let i=vec2i(floor(p));let f=fract(p);let u=f*f*(3.0-2.0*f);
  return mix(mix(rainUnit(rainHash(i,salt)),rainUnit(rainHash(i+vec2i(1,0),salt)),u.x),
    mix(rainUnit(rainHash(i+vec2i(0,1),salt)),rainUnit(rainHash(i+vec2i(1,1),salt)),u.x),u.y);
}
// The rings of the drops falling on standing water: each cell of two lattices is struck once a beat at its own moment,
// as often as the rain is heavy, and its ring runs out from where it struck, widening and dying. The water's slope there
// (d height / dx, d height / dz), gone where a pixel is wider than a ring.
fn rainRings(xz:vec2f,falling:f32,time:f32,foot:f32)->vec2f {
  let fade=1.0-smoothstep(0.025,0.16,foot);
  if(falling<=0.001||fade<=0.0){return vec2f(0.0);}
  var slope=vec2f(0.0);
  for(var layer=0u;layer<2u;layer++){
    let scale=select(3.1,4.7,layer==1u);
    let p=xz*scale+f32(layer)*vec2f(17.3,5.9);
    let base=vec2i(floor(p));
    for(var j=-1;j<=1;j++){
      for(var i=-1;i<=1;i++){
        let cell=base+vec2i(i,j);
        let h=rainHash(cell,layer+7u);
        if(rainUnit(h)>falling){continue;}
        let struck=vec2f(cell)+vec2f(rainUnit(rainHash(cell,layer+23u)),rainUnit(rainHash(cell,layer+41u)));
        let age=fract(time*1.1+rainUnit(rainHash(cell,layer+59u)));
        let off=p-struck;let d=length(off);
        let s=(d-age*1.25)*9.0;
        let life=(1.0-age)*(1.0-age)*exp(-s*s*0.35);
        // d/dd of sin(s)·exp(-0.35 s²), the ring's profile across its crest, in cells
        let rise=(cos(s)-0.7*s*sin(s))*9.0*life;
        slope+=off/max(d,1e-4)*rise*scale;
      }
    }
  }
  return slope*0.014*fade;
}
` + SNOW_SURFACE_WGSL + /* wgsl */ `
// The metres one pixel spans at a point, for a material that has no derivatives of its own at hand.
fn rainPixelFoot(world:vec3f)->f32 { return distance(F.camPos.xyz,world)*2.0*length(F.camUp.xyz)/max(F.screen.y,1.0); }
// The sky a wet film mirrors as a share of the light, water's Fresnel at the eye's angle: for a material that has no
// microfacet term of its own to carry the film.
fn rainFilmMirror(n:vec3f,view:vec3f,film:f32)->f32 {
  let c=clamp(1.0-max(dot(n,view),0.0),0.0,1.0);let c2=c*c;
  return film*(0.02+0.98*c2*c2*c);
}
// One surface in the weather: albedo, roughness and normal as the snow and the rain leave them, the film's wetness (the
// larger of the rain's, the snow's and what the caller already had wet, by the sea or a pool of its own), the standing
// water's share and the snow's cover (js/wgsl/snow-surface.js snowOn), which lies under the rain: rain on snow soaks it
// to slush, and no water stands where snow lies.
// foot: metres a pixel spans there. porosity: 0 drinks nothing … 1 soil or thatch. sky: the share of the sky the face
// sees (0 under eaves or a dense crown). holds: 0 sheds all water (walls, leaves, cloth), 1 level ground, more for ruts
// and paving, which the snow takes as a way trodden.
fn rainWetSurface(albedo:vec3f,roughness:f32,n:vec3f,world:vec3f,foot:f32,porosity:f32,sky:f32,holds:f32,already:f32)->RainWet {
  return rainWetStanding(albedo,roughness,n,world,foot,porosity,sky,holds,already,-1.0,1.0);
}
// The same for a thin thing standing 'stand' metres over the ground (js/wgsl/snow-surface.js snowOn): buried below the
// snow lying there, above it holding the share 'catches' of the snow; stand < 0 is a surface, as rainWetSurface.
fn rainWetStanding(albedo:vec3f,roughness:f32,n:vec3f,world:vec3f,foot:f32,porosity:f32,sky:f32,holds:f32,already:f32,stand:f32,catches:f32)->RainWet {
  var out=RainWet(albedo,roughness,n,clamp(already,0.0,1.0),0.0,0.0);
  // No snow lies where the sea or a pool already wets the face.
  var snow=snowOn(n,world,foot,sky,2.0*max(holds-1.0,0.0),stand,catches);
  let bare=1.0-smoothstep(0.3,0.9,already);
  snow.cover*=bare;
  snow.wet*=bare;
  if(snow.cover>0.0){
    out.albedo=mix(albedo,snow.albedo,snow.cover);
    out.roughness=mix(roughness,snow.roughness,snow.cover);
    out.wet=max(out.wet*(1.0-snow.cover),snow.wet);
    out.snow=snow.cover;
  }
  let w=rainWeather();
  if(w.x<=0.0005&&w.y<=0.0005){return out;}
  let drinks=mix(porosity,1.0,snow.cover);
  // Where it reaches: every face open upward, windward walls as hard as the wind drives it, the splash and the run-off
  // on any wall; next to nothing beneath.
  let wind=F.windP[0];
  let towards=wind.xy/max(length(wind.xy),1e-4);
  let driven=clamp(wind.z/14.0,0.0,1.0);
  let up=clamp(n.y,0.0,1.0);
  let side=length(n.xz);
  let windward=clamp(-dot(n.xz,towards)/max(side,1e-4),0.0,1.0)*side*driven;
  let reach=max(up,0.3*side+0.7*windward)*smoothstep(-0.4,0.05,n.y)*smoothstep(0.06,0.5,sky);
  // Unevenly: a downpour soaks it all; a shower, or ground drying after one, is wet in patches, and rivulets run down
  // walls smoothly across corners without an axis-swap seam. Where a pixel is wider than a patch it takes the mean.
  let wallW=smoothstep(0.2,0.8,n.x*n.x/max(n.x*n.x+n.z*n.z,1e-4));
  let patches=mix(0.5,rainNoise(world.xz*0.7+vec2f(world.y*0.3),3u)*0.65+rainNoise(world.xz*2.3+vec2f(world.y),5u)*0.35,1.0-smoothstep(0.3,1.2,foot));
  let streakFade=(1.0-smoothstep(0.04,0.24,foot))*side;
  let streakStatic=mix(rainNoise(vec2f(world.x*5.0,world.y*0.35),11u),rainNoise(vec2f(world.z*5.0,world.y*0.35),13u),wallW);
  let runY=world.y*0.55+F.reserved.w*0.55;
  let streakFlow=mix(rainNoise(vec2f(world.x*6.5,runY),23u),rainNoise(vec2f(world.z*6.5,runY),27u),wallW);
  let streak=mix(0.5,mix(streakStatic,streakFlow,clamp(w.z,0.0,1.0)*0.45),streakFade);
  let lie=mix(patches,streak,side*0.6);
  let film=smoothstep(lie*0.5,lie*0.5+0.5,w.x*reach);
  // The porous drink it and darken once here, richer in colour; damp roughness stays tactile while only puddles mirror.
  let soak=film*clamp(drinks,0.0,1.0);
  let luma=dot(out.albedo,vec3f(0.2126,0.7152,0.0722));
  out.albedo=max(mix(vec3f(luma),out.albedo,1.0+0.18*soak)*(1.0-0.38*soak),vec3f(0.0));
  let sheen=smoothstep(0.45*drinks,0.45*drinks+0.4,film);
  out.roughness=mix(out.roughness,min(out.roughness,0.18+0.26*drinks),sheen);
  out.wet=max(out.wet,sheen);
  // Standing water in the level ground's hollows, open to the sky, ramping smoothly from zero so puddles form gradually
  // and recede back into the deepest hollows as they evaporate. Far, a pixel takes the share of ground under water.
  if(holds>0.0&&w.y>0.0005){
    let level=smoothstep(0.93,0.99,n.y)*smoothstep(0.3,0.7,sky);
    let hollow=rainNoise(world.xz*0.23,17u)*0.62+rainNoise(world.xz*0.9,19u)*0.38;
    let fill=clamp(w.y*holds,0.0,1.4);
    let brim=0.56*fill/(0.45+fill);
    let edge=max(0.015,foot*0.045);
    let near=smoothstep(-edge,edge,brim-hollow)*smoothstep(0.0,0.12,fill);
    let share=smoothstep(0.16,0.44,brim)*0.36;
    out.pool=level*mix(near,share,smoothstep(1.5,8.0,foot))*(1.0-snow.cover);
    if(out.pool>0.0){
      let s=rainRings(world.xz,w.z,F.reserved.w,foot);
      out.albedo=mix(out.albedo,out.albedo*0.58,out.pool);
      out.roughness=mix(out.roughness,0.035,out.pool);
      out.normal=normalize(mix(n,normalize(vec3f(-s.x,1.0,-s.y)),out.pool));
      out.wet=max(out.wet,out.pool);
    }
  }
  return out;
}
`;
