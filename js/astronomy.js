import { OceanAstronomyEngine } from './vendor/astronomy-engine.js';
import { getOceanStars, POLARIS_TUPLE, ACRUX_TUPLE, CANOPUS_TUPLE } from './star-catalog.js';

const ASTRO_RAD=Math.PI/180,ASTRO_AU_KM=149597870.7,ASTRO_J2000=Date.UTC(2000,0,1,12),ASTRO_YEAR_MS=365.25*86400000;
// Night adaptation: the working light that makes a full Moon read about a twentieth of day,
// and how steeply fainter skies fall away from it. Stevens' brightness power is near a third.
const NIGHT_FULL_MOON_IRRADIANCE=3.4e-5,NIGHT_FULL_MOON_LEVEL=.84,NIGHT_ADAPTATION_POWER=.345,NIGHT_BASE_EXPOSURE=1.35;
const astroClamp=(x,a,b)=>Math.max(a,Math.min(b,x));
const astroUnit=a=>{const l=Math.hypot(...a)||1;return a.map(x=>x/l);};
const astroCross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
export function astronomyDirection(azimuth,altitude){const a=azimuth*ASTRO_RAD,h=altitude*ASTRO_RAD;return [Math.sin(a)*Math.cos(h),Math.sin(h),-Math.cos(a)*Math.cos(h)];}
export function astronomyObserver(anchor,position={x:0,z:0}){
  // Great-circle displacement in metres; does not extrapolate the island's local map.
  const east=(position.x||0)-anchor.x,north=-((position.z||0)-anchor.z),distance=Math.hypot(east,north)/6371008.8;
  const bearing=Math.atan2(east,north),lat=anchor.latitude*ASTRO_RAD,lon=anchor.longitude*ASTRO_RAD;
  const phi=Math.asin(astroClamp(Math.sin(lat)*Math.cos(distance)+Math.cos(lat)*Math.sin(distance)*Math.cos(bearing),-1,1));
  const lambda=lon+Math.atan2(Math.sin(bearing)*Math.sin(distance)*Math.cos(lat),Math.cos(distance)-Math.sin(lat)*Math.sin(phi));
  return {latitude:phi/ASTRO_RAD,longitude:((lambda/ASTRO_RAD+540)%360)-180,height:Math.max(0,position.eye||0)};
}
export function computeAstronomy(date,observer){
  const A=OceanAstronomyEngine,t=new Date(date),o=new A.Observer(observer.latitude,observer.longitude,observer.height||0);
  if(!Number.isFinite(t.getTime()))throw new RangeError('Invalid astronomical date');
  const rotation=A.Rotation_EQJ_HOR(t,o);
  const world=a=>{const v=A.RotateVector(rotation,new A.Vector(...a,A.MakeTime(t)));return [-v.y,v.z,-v.x];};
  const body=name=>{const eq=A.Equator(name,t,o,true,true),g=A.Horizon(t,o,eq.ra,eq.dec),h=A.Horizon(t,o,eq.ra,eq.dec,'normal');return {direction:astronomyDirection(h.azimuth,h.altitude),altitude:h.altitude,geometricAltitude:g.altitude,azimuth:h.azimuth,distanceKm:eq.dist*ASTRO_AU_KM};};
  const sun=body('Sun'),moon=body('Moon'),mi=A.Illumination('Moon',t),si=A.Illumination('Sun',t);
  const sg=A.GeoVector('Sun',t,true),mg=A.GeoVector('Moon',t,true);
  moon.sunDirection=astroUnit(world([sg.x-mg.x,sg.y-mg.y,sg.z-mg.z]));
  moon.right=astroUnit(astroCross(moon.direction,Math.abs(moon.direction[1])>.999?[0,0,1]:[0,1,0]));
  moon.up=astroUnit(astroCross(moon.right,moon.direction));
  moon.radius=Math.asin(1737.4/moon.distanceKm);moon.phase=mi.phase_fraction;moon.phaseAngle=mi.phase_angle;moon.phaseLongitude=A.MoonPhase(t);
  moon.irradiance=14*Math.pow(10,-.4*(mi.mag-si.mag));
  const alpha=mi.phase_angle*ASTRO_RAD;moon.lambert=Math.max(.002,(Math.sin(alpha)+(Math.PI-alpha)*Math.cos(alpha))/Math.PI);
  const matrix=new Float32Array(16);for(let i=0;i<3;i++){const axis=[0,0,0];axis[i]=1;matrix.set(world(axis),i*4);}matrix[15]=1;
  const twilight=astroClamp((-sun.altitude-4)/12,0,1),moonAbove=Math.max(0,moon.direction[1]);
  // Exposure is presentation, never a change to the Sun/Moon energy ratio.
  const exposureScale=1+(Math.pow(twilight,2)*7999)/(1+moon.irradiance*moonAbove*10000);
  // Night vision compresses light far more than a fixed exposure can: felt brightness follows
  // roughly the cube root of illuminance. Full Moon, quarter Moon and starlight differ by about
  // 25:1 and 125:1 in lux, yet all stay legible to adapted eyes. Exposure stays where it is so
  // stars and faint residuals keep their tuning; the Moon's working light carries the difference.
  const adaptedLevel=NIGHT_FULL_MOON_LEVEL*Math.pow(Math.max(moon.irradiance,1e-9)/NIGHT_FULL_MOON_IRRADIANCE,NIGHT_ADAPTATION_POWER);
  const adaptationGain=Math.max(1,adaptedLevel/(Math.max(moon.irradiance,1e-9)*NIGHT_BASE_EXPOSURE*exposureScale));
  moon.lightGain=1+(adaptationGain-1)*twilight;
  return {date:t.toISOString(),observer:{...observer},sun,moon,starRotation:matrix,starVisibility:twilight,exposureScale,shadowDirection:sun.direction[1]>0?sun.direction:moon.direction,moonShadows:sun.direction[1]<=0&&moon.direction[1]>0};
}
export function propagatedStars(date){
  const years=(new Date(date).getTime()-ASTRO_J2000)/ASTRO_YEAR_MS;
  return getOceanStars().map(star=>({hip:star[0],name:star[1],direction:astroUnit([star[2]+star[5]*years,star[3]+star[6]*years,star[4]+star[7]*years]),magnitude:star[8],colorIndex:star[9]}));
}
export function createAstronomyClock(search=new URLSearchParams(),position={x:0,z:0}){
  const number=(key,fallback,min,max)=>search.has(key)&&Number.isFinite(+search.get(key))?astroClamp(+search.get(key),min,max):fallback;
  const requested=search.get('astroDate'),epoch=Date.parse(requested||'1550-04-01T00:00:00Z');
  const latInit=search.has('latitude')?number('latitude',17.635,-90,90):number('lat',17.635,-90,90);
  const lonInit=search.has('longitude')?number('longitude',-63.238,-180,180):number('lon',-63.238,-180,180);
  const clock={mode:search.get('skyMode')==='astronomy'?'astronomy':'manual',epochMs:Number.isFinite(epoch)?epoch:Date.UTC(1550,3,1),elapsedSeconds:0,rate:number('astroRate',1,0,3600),stars:search.get('stars')!=='0',constellations:search.get('constellations')==='1',anchor:{latitude:latInit,longitude:lonInit,x:position.x||0,z:position.z||0},state:null,revision:0};
  let sampled=-Infinity,anchorKey='';
  clock.set=(values={},boat=position)=>{
    if(values.mode!==undefined)clock.mode=values.mode==='astronomy'?'astronomy':'manual';
    if(values.date!==undefined){const t=Date.parse(values.date);if(!Number.isFinite(t))throw new RangeError('Enter a valid date');clock.epochMs=t;clock.elapsedSeconds=0;}
    if(values.latitude!==undefined||values.longitude!==undefined){const latitude=Number(values.latitude??clock.anchor.latitude),longitude=Number(values.longitude??clock.anchor.longitude);if(!Number.isFinite(latitude)||!Number.isFinite(longitude))throw new RangeError('Invalid observer position');clock.anchor={latitude:astroClamp(latitude,-90,90),longitude:astroClamp(longitude,-180,180),x:boat.x||0,z:boat.z||0};}
    for(const key of ['stars','constellations'])if(values[key]!==undefined)clock[key]=!!values[key];
    if(values.rate!==undefined)clock.rate=astroClamp(Number(values.rate)||0,0,3600);
    sampled=-Infinity;clock.revision++;return clock.update(0,boat);
  };
  clock.update=(elapsed=0,boat=position)=>{
    if(clock.mode==='astronomy')clock.elapsedSeconds+=Math.max(0,elapsed)*clock.rate;
    const now=clock.epochMs+clock.elapsedSeconds*1000,o=astronomyObserver(clock.anchor,boat),key=[Math.round(o.latitude*200),Math.round(o.longitude*200),Math.round(o.height/50)].join(',');
    if(!clock.state||Math.abs(now-sampled)>=1000||key!==anchorKey){clock.state=computeAstronomy(now,o);sampled=now;anchorKey=key;}
    return clock.state;
  };
  clock.share=()=>({skyMode:clock.mode,astroDate:new Date(clock.epochMs+clock.elapsedSeconds*1000).toISOString(),astroRate:clock.rate,latitude:clock.state?.observer.latitude??clock.anchor.latitude,longitude:clock.state?.observer.longitude??clock.anchor.longitude,stars:clock.stars?'1':'0',constellations:clock.constellations?'1':'0'});
  clock.update(0,position);return clock;
}
export function writeAstronomyFrame(frame,clock){
  if(frame.length<132)throw new RangeError('Celestial Frame requires 132 floats / 528 bytes');
  const s=clock.state,m=s.moon,active=clock.mode==='astronomy';
  // The disc divides by the Lambert term, so raising both leaves its own radiance physical.
  frame.set(m.direction,96);frame[99]=active?m.irradiance*m.lightGain:0;frame.set(m.right,100);frame[103]=m.radius;
  frame.set(m.up,104);frame[107]=m.phase;frame.set(m.sunDirection,108);frame[111]=m.lambert*m.lightGain;
  frame[112]=active?1:0;frame[113]=active&&clock.stars?s.starVisibility:0;frame[114]=active&&clock.constellations?s.starVisibility:0;frame[115]=active&&s.moonShadows?1:0;frame.set(s.starRotation,116);
}

const POLARIS_STAR=POLARIS_TUPLE;
export function horizonDipDegrees(eyeHeightMetres=1.7){
  return (1.76/60)*Math.sqrt(Math.max(0,Number(eyeHeightMetres)||0));
}
function southernStarSight(starTuple,state,t,A,years,m,lstHours,dip){
  const eqj=astroUnit([starTuple[2]+starTuple[5]*years,starTuple[3]+starTuple[6]*years,starTuple[4]+starTuple[7]*years]);
  const dir=[m[0]*eqj[0]+m[4]*eqj[1]+m[8]*eqj[2],m[1]*eqj[0]+m[5]*eqj[1]+m[9]*eqj[2],m[2]*eqj[0]+m[6]*eqj[1]+m[10]*eqj[2]];
  const geoAlt=Math.asin(astroClamp(dir[1],-1,1))/ASTRO_RAD;
  const az=((Math.atan2(dir[0],-dir[2])/ASTRO_RAD)%360+360)%360;
  const eqd=A.RotateVector(A.Rotation_EQJ_EQD(t),new A.Vector(eqj[0],eqj[1],eqj[2],A.MakeTime(t)));
  const dec=Math.asin(astroClamp(eqd.z/Math.hypot(eqd.x,eqd.y,eqd.z),-1,1))/ASTRO_RAD;
  const raHours=((Math.atan2(eqd.y,eqd.x)*12/Math.PI)+24)%24;
  const haRad=(lstHours-raHours)*15*ASTRO_RAD;
  // Southern Hemisphere latitude from lower/upper meridian or hour-angle star sight (Regimento do Cruzeiro do Sul):
  // south polar distance p = 90 + dec (since dec < 0); at culmination south of observer, lat ≈ dec + (90 - alt) or -(alt - p*cos(HA)).
  const southPolarDistance=90+dec;
  const guardCorrection=-southPolarDistance*Math.cos(haRad);
  const zenithDistance=90-geoAlt;
  const meridianLatitude=state.observer.latitude<=dec?dec-zenithDistance:dec+zenithDistance;
  return {
    name:starTuple[1],
    visible:geoAlt>0&&state.starVisibility>0.05,
    geometricAltitude:geoAlt,
    sextantAltitude:geoAlt+dip,
    azimuth:az,
    declination:dec,
    polarDistanceDegrees:southPolarDistance,
    guardCorrectionDegrees:guardCorrection,
    meridianLatitude,
    estimatedLatitude:-(geoAlt+guardCorrection),
  };
}
export function celestialNavigationSight(state,{eyeHeight=state?.observer?.height??1.7}={}){
  if(!state?.date||!state?.observer||!state?.sun)throw new Error('Celestial navigation sight requires an astronomy state');
  const A=OceanAstronomyEngine,t=new Date(state.date),o=new A.Observer(state.observer.latitude,state.observer.longitude,Math.max(0,eyeHeight));
  const dip=horizonDipDegrees(eyeHeight);
  const years=(t.getTime()-ASTRO_J2000)/ASTRO_YEAR_MS,s=POLARIS_STAR;
  const eqj=astroUnit([s[2]+s[5]*years,s[3]+s[6]*years,s[4]+s[7]*years]);
  const m=state.starRotation;
  const dir=[m[0]*eqj[0]+m[4]*eqj[1]+m[8]*eqj[2],m[1]*eqj[0]+m[5]*eqj[1]+m[9]*eqj[2],m[2]*eqj[0]+m[6]*eqj[1]+m[10]*eqj[2]];
  const polarisGeoAlt=Math.asin(astroClamp(dir[1],-1,1))/ASTRO_RAD;
  const polarisAz=((Math.atan2(dir[0],-dir[2])/ASTRO_RAD)%360+360)%360;
  const eqd=A.RotateVector(A.Rotation_EQJ_EQD(t),new A.Vector(eqj[0],eqj[1],eqj[2],A.MakeTime(t)));
  const polarisDec=Math.asin(astroClamp(eqd.z/Math.hypot(eqd.x,eqd.y,eqd.z),-1,1))/ASTRO_RAD;
  const polarisRaHours=((Math.atan2(eqd.y,eqd.x)*12/Math.PI)+24)%24;
  const gstHours=A.SiderealTime(t),lstHours=((gstHours+state.observer.longitude/15)%24+24)%24;
  const polarisHaRad=(lstHours-polarisRaHours)*15*ASTRO_RAD;
  const polarDistance=90-polarisDec,guardCorrection=-polarDistance*Math.cos(polarisHaRad);
  const sunEq=A.Equator('Sun',t,o,true,true);
  const sunHaHours=((lstHours-sunEq.ra+36)%24)-12;
  const localSolarHours=((12+sunHaHours)%24+24)%24;
  const utcHoursExact=t.getUTCHours()+t.getUTCMinutes()/60+t.getUTCSeconds()/3600+t.getUTCMilliseconds()/3600000;
  const estimatedLongitude=(((localSolarHours-utcHoursExact)*15+540)%360)-180;
  const zenithDistance=90-state.sun.geometricAltitude;
  let meridianLatitude=state.observer.latitude>=sunEq.dec?sunEq.dec+zenithDistance:sunEq.dec-zenithDistance;
  // Exact ex-meridian spherical reduction (sin h = sin φ sin δ + cos φ cos δ cos H) so forenoon/afternoon sights
  // within the noon-sight window yield true latitude instead of biasing by the hour-angle zenith drop.
  if(Math.abs(sunHaHours)<=3.5){
    const decRad=sunEq.dec*ASTRO_RAD,haRad=sunHaHours*15*ASTRO_RAD,altRad=state.sun.geometricAltitude*ASTRO_RAD;
    const A=Math.sin(decRad),B=Math.cos(decRad)*Math.cos(haRad),R=Math.hypot(A,B);
    if(R>1e-6){
      const theta=Math.atan2(B,A),asinVal=Math.asin(astroClamp(Math.sin(altRad)/R,-1,1));
      const wrap=deg=>((deg+180)%360+360)%360-180;
      const cands=[wrap((asinVal-theta)/ASTRO_RAD),wrap((Math.PI-asinVal-theta)/ASTRO_RAD)].filter(d=>Math.abs(d)<=90);
      if(cands.length){
        cands.sort((a,b)=>Math.abs(a-state.observer.latitude)-Math.abs(b-state.observer.latitude));
        meridianLatitude=cands[0];
      }
    }
  }
  const crux=southernStarSight(ACRUX_TUPLE,state,t,A,years,m,lstHours,dip);
  const canopus=southernStarSight(CANOPUS_TUPLE,state,t,A,years,m,lstHours,dip);
  return {
    eyeHeightMetres:Math.max(0,eyeHeight),
    horizonDipDegrees:dip,
    polaris:{
      visible:polarisGeoAlt>0&&state.starVisibility>0.05,
      geometricAltitude:polarisGeoAlt,
      sextantAltitude:polarisGeoAlt+dip,
      azimuth:polarisAz,
      declination:polarisDec,
      polarDistanceDegrees:polarDistance,
      guardCorrectionDegrees:guardCorrection,
      altitudeLatitude:polarisGeoAlt,
      estimatedLatitude:polarisGeoAlt+guardCorrection,
    },
    crux,
    canopus,
    solar:{
      visible:state.sun.altitude>0,
      altitude:state.sun.altitude,
      geometricAltitude:state.sun.geometricAltitude,
      sextantAltitude:state.sun.altitude+dip,
      azimuth:state.sun.azimuth,
      declination:sunEq.dec,
      zenithDistance,
      meridianLatitude,
      localSolarHours,
      estimatedLongitude,
    },
  };
}
