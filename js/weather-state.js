// Authored weather events, independent of the looping FFT clock and sailing speed.
export const STORM_WEATHER={rain:1,precipitation:0,thunder:.85,clouds:.94,cloudBase:.65,
  cloudDepth:4.5,cloudDensity:1.8,cloudAnvil:1,haze:7,
  cirrus:.42,altocumulus:.45,frontKind:2,frontStrength:.88,frontDist:2.5,stormDist:11,rainbowGain:1};
export const WARM_FRONT_WEATHER={rain:.12,precipitation:0,thunder:0,clouds:.52,cloudBase:1.15,
  cloudDepth:2.4,cloudDensity:1.15,cloudAnvil:.12,haze:2.1,
  cirrus:.82,altocumulus:.72,frontKind:1,frontStrength:.92,frontDist:18,stormDist:0,rainbowGain:1};
export const SQUALL_FRONT_WEATHER={rain:.08,precipitation:0,thunder:.72,clouds:.46,cloudBase:.85,
  cloudDepth:3.8,cloudDensity:1.45,cloudAnvil:.92,haze:1.6,
  cirrus:.38,altocumulus:.44,frontKind:2,frontStrength:.95,frontDist:14,stormDist:22,rainbowGain:1};
export const RAINBOW_SUNSET_WEATHER={rain:0,precipitation:0,thunder:.28,clouds:.34,cloudBase:1.05,
  cloudDepth:2.9,cloudDensity:1.25,cloudAnvil:.78,haze:0.95,
  cirrus:.58,altocumulus:.54,frontKind:3,frontStrength:.96,frontDist:3.5,stormDist:22,rainbowGain:1.25};
export const WEATHER_TYPES=['Rain','Snow','Sleet','Hail'];
export const weatherClamp=(x,lo=0,hi=1)=>Math.max(lo,Math.min(hi,Number.isFinite(x)?x:lo));

export function lightningEnvelope(age){
  // One discharge, a weaker return stroke, then a short cloud afterglow.
  if(age<0 || age>.65)return 0;
  return Math.min(1,Math.exp(-age*30)+.65*Math.exp(-Math.abs(age-.14)*70)+.15*Math.exp(-age*6));
}

// What of each kind of precipitation lies on what it falls on as water: rain, snow, sleet, hail.
export const PRECIPITATION_WATER=Object.freeze([1,0,.8,.25]);
// What the rain leaves, as authored visual rates: a downpour films a dry surface in under a minute and a shower in a few;
// sun and wind dry the film over a minute or two, and standing hollows recede and evaporate cleanly in a few minutes.
export const RAIN_WETS_S=45,RAIN_DRIES_S=90,RAIN_POOLS_S=200,RAIN_POOLS_DRY_S=210;
export function rainLeaves(state,falling,dt,{sun=0,clouds=.5,wind=0}={}){
  const dry=(.35+1.6*Math.max(0,sun)*(1-weatherClamp(clouds))+Math.min(30,Math.max(0,wind))/12)*(falling>.001?.08:1);
  const film=falling>.001?state.film+(1-state.film)*(1-Math.exp(-dt*falling/RAIN_WETS_S*(1+3*falling))):state.film;
  state.film=weatherClamp(film*Math.exp(-dt*dry/RAIN_DRIES_S));
  const brimming=falling*weatherClamp((state.film-.6)/.4);
  state.pool=weatherClamp((state.pool+(1-state.pool)*(1-Math.exp(-dt*brimming/RAIN_POOLS_S)))*Math.exp(-dt*dry/RAIN_POOLS_DRY_S));
  if(falling<=.001){
    if(state.film<5e-4)state.film=0;
    if(state.pool<5e-4)state.pool=0;
  }
  return state;
}
// The sky the cloud field is baked from. Where rain falls, a raining deck overhead (nimbostratus, low and deep): the sky,
// the light the land is given and the cloud shadow all follow it. In steps of a hundredth of cover or storm and a
// twentieth of a kilometre or of haze, no coarser than the controls' own, so a weather coming on gradually (a passage,
// a port's day) rebakes the cloud field and the light a step at a time, never every frame.
export function cloudFieldSky(settings,out={}){
  const rain=weatherClamp(settings.rain),wet=rain>.001,step=(x,n)=>Math.round(x*n)/n;
  Object.assign(out,settings);
  const clouds=settings.clouds??0,base=settings.cloudBase??1.5,depth=settings.cloudDepth??2.2,density=settings.cloudDensity??1;
  out.clouds=step(wet?Math.max(clouds,.72+.26*rain):clouds,100);
  out.cloudBase=step(wet?Math.min(base,1.25-.6*rain):base,20);
  out.cloudDepth=step(wet?Math.max(depth,1.6+2.8*rain):depth,20);
  out.cloudDensity=step(wet?Math.max(density,1+.8*rain):density,20);
  out.cloudAnvil=step(settings.cloudAnvil??.15,100);
  if(Number.isFinite(settings.haze))out.haze=step(settings.haze,20);
  if(Number.isFinite(settings.cirrus))out.cirrus=step(weatherClamp(settings.cirrus),100);
  if(Number.isFinite(settings.altocumulus))out.altocumulus=step(weatherClamp(settings.altocumulus),100);
  if(Number.isFinite(settings.frontStrength))out.frontStrength=step(weatherClamp(settings.frontStrength),100);
  return out;
}

// The sky the world's own weather makes over a port, by the board's word for its day (Castle & Commons W.weather.state):
// a fair day's scattered cloud, an overcast, a day of rain, a storm, a snowy day. What falls is the air's (precipitationAt):
// a mild port's snowy day rains, a hard winter's rain and storms come as snow.
export const BOARD_SKY=Object.freeze({
  clear:Object.freeze({clouds:.24,rain:0,thunder:0,haze:1,cloudAnvil:0,cirrus:.26,altocumulus:.12,frontKind:0,frontStrength:0}),
  overcast:Object.freeze({clouds:.86,rain:0,thunder:0,haze:1.8,cloudAnvil:0,cirrus:.62,altocumulus:.58,frontKind:1,frontStrength:.65}),
  rain:Object.freeze({clouds:.9,rain:.55,thunder:0,haze:3.6,cloudAnvil:0,cirrus:.5,altocumulus:.45,frontKind:1,frontStrength:.8}),
  storm:Object.freeze({...STORM_WEATHER,rain:.9}),
  snow:Object.freeze({clouds:.92,rain:.5,thunder:0,haze:3.2,cloudAnvil:0,cirrus:.55,altocumulus:.4,frontKind:1,frontStrength:.7}),
});
export function boardSky(state,airC=10,out={}){
  const sky=BOARD_SKY[state];
  if(!sky)return null;
  Object.assign(out,sky);
  out.precipitation=sky.rain>0?precipitationAt(airC):0;
  return out;
}

// ---------------------------------------------------------------------------------------------
// The air, and the snow it lets lie.
// ---------------------------------------------------------------------------------------------
const YEAR_DAYS=365.2425,DAY_S=86400;
const dayOfYearAt=ms=>{const y=new Date(ms).getUTCFullYear();return (ms-Date.UTC(y,0,1))/(DAY_S*1000);};
// The air cools this much a metre up (the standard atmosphere's lapse).
export const AIR_LAPSE_C_PER_M=.0065;
// The air's mean on a date at sea level, °C: the climate's monthly means between their mid-months, or, for a climate
// that keeps only its mean, coldest and warmest months, the year's wave between them, warmest in late July north of
// the line and late January south of it.
export function climateDayTempC(climate,dateMs,latitude=climate?.latitude??40){
  const d=dayOfYearAt(dateMs),months=climate?.monthlyTempC;
  if(Array.isArray(months)&&months.length===12&&months.every(Number.isFinite)){
    const m=(d/(YEAR_DAYS/12)-.5+12)%12,i=Math.floor(m),f=m-i;
    return months[i]+(months[(i+1)%12]-months[i])*f;
  }
  const mean=climate?.meanAnnualTempC??15,cold=climate?.coldestMonthTempC??mean-5,warm=climate?.warmestMonthTempC??mean+5;
  return mean+(warm-cold)/2*Math.cos(2*Math.PI*(d-(latitude<0?17:200))/YEAR_DAYS);
}
// The rain the climate gives on a day of the year, mm of water: its month's, or a twelfth of its year's.
export function climateDayPrecipMm(climate,dateMs){
  const d=dayOfYearAt(dateMs),months=climate?.monthlyPrecipMm;
  if(Array.isArray(months)&&months.length===12&&months.every(Number.isFinite)){
    const m=(d/(YEAR_DAYS/12)-.5+12)%12,i=Math.floor(m),f=m-i;
    return (months[i]+(months[(i+1)%12]-months[i])*f)/(YEAR_DAYS/12);
  }
  return (climate?.annualPrecipMm??900)/YEAR_DAYS;
}
// The air at sea level now, °C: the day's mean and its swing about it, coldest before dawn and warmest in mid-afternoon
// by the sun's own hour at `longitude`, its swing a third as wide under a full overcast.
export function climateAirTempC(climate,dateMs,{longitude=climate?.longitude??0,latitude=climate?.latitude??40,clouds=.5}={}){
  if(!Number.isFinite(dateMs))return null;
  const hour=((new Date(dateMs).getUTCHours()+new Date(dateMs).getUTCMinutes()/60+longitude/15)%24+24)%24;
  return climateDayTempC(climate,dateMs,latitude)+4.5*(1-.68*weatherClamp(clouds))*Math.cos(2*Math.PI*(hour-15)/24);
}
// What falls at a temperature: snow below half a degree, sleet to two and a half, rain above (WEATHER_TYPES).
export const precipitationAt=airC=>airC<.5?1:airC<2.5?2:0;

// The snow on the ground, a pack for each of four heights (the land's own, a hillside, an upland, a mountain), each its
// water (snow-water equivalent, mm, which is kg/m²), its depth (m) and the water held in it (mm). What falls is the
// sky's: the heaviest snowfall brings 3 mm of water an hour (a few centimetres of snow), a downpour on snow 6 mm.
// Fresh snow is as light as the cold it falls in (Hedstrom and Pomeroy 1998: 68 kg/m³ in a hard frost, 119 at the
// thaw) and settles to 300 kg/m³ over days, to 420 when wet. It melts by degree-days, 3.5 mm a day for each degree
// above freezing, and faster in sun; it holds 8% of its water as liquid and refreezes what it holds in a frost.
export const SNOW_BANDS_M=Object.freeze([0,400,1000,2000]);
export const SNOW_FALL_MM_H=3,RAIN_ON_SNOW_MM_H=6;
const SNOW_MELT_MM_C_DAY=3.5,SNOW_SUN_MELT_MM_DAY=5,SNOW_REFREEZE_MM_C_DAY=1.2,SNOW_HOLDS_LIQUID=.08;
const SNOW_SETTLED_KG_M3=300,SNOW_WET_KG_M3=420,SNOW_SETTLES_DAYS=4,SNOW_WET_SETTLES_DAYS=1.2;
// More falls the higher the ground: half as much again at a thousand metres.
const snowOrographic=h=>1+h/2000;
export const freshSnowDensity=airC=>67.9+51.3*Math.exp(Math.min(0,airC)/2.6);
export function createSnowpack(){
  return {bands:SNOW_BANDS_M.map(height=>({height,swe:0,depth:0,liquid:0})),fresh:0,wet:0,airC:null,falling:0,place:null,dateMs:null,
    // The depth at a height, m, between the bands' (the shaders' rule, js/wgsl/snow-surface.js).
    depthAt(height){const b=this.bands;if(height<=b[0].height)return b[0].depth;
      for(let i=1;i<b.length;i++)if(height<=b[i].height){const f=(height-b[i-1].height)/(b[i].height-b[i-1].height);return b[i-1].depth+(b[i].depth-b[i-1].depth)*f;}
      return b[b.length-1].depth;},
  };
}
// One band over `dt` seconds at `airC` (its own height's), given the snow and rain falling on it (mm of water) and the
// melt the warmth and sun bring (mm of water, before the pack's own limit).
function snowBandStep(band,dt,airC,snowMm,rainMm,meltMm){
  // Bare ground above a degree melts what lands on it; only a pack already lying keeps it. A trace under 0.05 mm is
  // swept away unless snow is landing faster than it melts, so a fall stepped frame by frame lies as one stepped whole.
  const lands=snowMm>0&&(band.swe>0||airC<=1),gaining=lands&&snowMm>meltMm;
  if(lands){band.swe+=snowMm;band.depth+=snowMm/freshSnowDensity(airC);}
  if(!(band.swe>0)||band.swe<=.05&&!gaining){band.swe=band.depth=band.liquid=0;return;}
  const melt=Math.min(band.swe,Math.max(0,meltMm));
  if(melt>0){band.depth*=1-melt/band.swe;band.swe-=melt;band.liquid+=melt;}
  band.liquid+=rainMm;
  if(airC<0&&band.liquid>0){const frozen=Math.min(band.liquid,SNOW_REFREEZE_MM_C_DAY*-airC*dt/DAY_S);band.liquid-=frozen;band.swe+=frozen;}
  band.liquid=Math.min(band.liquid,SNOW_HOLDS_LIQUID*band.swe); // the rest runs off
  if(!(band.swe>0)||band.swe<=.05&&!gaining){band.swe=band.depth=band.liquid=0;return;}
  const wet=weatherClamp(band.liquid/(SNOW_HOLDS_LIQUID*band.swe)),settled=band.swe/(SNOW_SETTLED_KG_M3+(SNOW_WET_KG_M3-SNOW_SETTLED_KG_M3)*wet);
  if(band.depth>settled)band.depth=settled+(band.depth-settled)*Math.exp(-dt/(DAY_S*(SNOW_SETTLES_DAYS+(SNOW_WET_SETTLES_DAYS-SNOW_SETTLES_DAYS)*wet)));
  band.depth=Math.max(band.depth,band.swe/917); // never denser than ice
}
// How fresh the surface is (1 just fallen, 0 old and grey) after `snowMm` of new snow and `dt` seconds of ageing, the
// faster for melting.
function snowFreshen(pack,dt,snowMm,melting){
  pack.fresh+=(1-pack.fresh)*(1-Math.exp(-snowMm/3));
  pack.fresh*=Math.exp(-dt/(DAY_S*(melting?1.5:6)));
}
function snowSummary(pack){
  const lying=pack.bands.find(b=>b.swe>0);
  pack.wet=lying?weatherClamp(lying.liquid/(SNOW_HOLDS_LIQUID*lying.swe)):0;
  if(!pack.bands.some(b=>b.swe>0))pack.fresh=0;
  return pack;
}
// The pack as a career keeps it, and laid back from what was kept: a save from elsewhere, or broken, leaves it as it is.
export function serializeSnowpack(pack){
  return {place:pack.place,dateMs:pack.dateMs,fresh:+pack.fresh.toFixed(3),
    bands:pack.bands.map(b=>[+b.swe.toFixed(2),+b.depth.toFixed(4),+b.liquid.toFixed(2)])};
}
export function restoreSnowpack(pack,saved){
  const bands=saved?.bands;
  if(typeof saved?.place!=='string'||!Number.isFinite(saved.dateMs)||!Array.isArray(bands)||bands.length!==pack.bands.length
    ||!bands.every(b=>Array.isArray(b)&&b.length===3&&b.every(x=>Number.isFinite(x)&&x>=0)))return false;
  bands.forEach(([swe,depth,liquid],i)=>Object.assign(pack.bands[i],{swe,depth,liquid}));
  pack.fresh=weatherClamp(saved.fresh);pack.place=saved.place;pack.dateMs=saved.dateMs;
  snowSummary(pack);
  return true;
}
// Snow over `dt` seconds of the game's own clock (its date's step, whatever the pace), from the sky as it stands: the
// air at sea level, what is falling (`intensity`, 0…1, of `type`, WEATHER_TYPES), the sun's height (sin) and the cloud.
// Long steps go in hours.
export function stepSnowpack(pack,dt,{airC,intensity=0,type=0,sun=0,clouds=.5,orographicChillC=0,lapseRateCPerM=AIR_LAPSE_C_PER_M}={}){
  if(!(dt>0)||!Number.isFinite(airC))return pack;
  pack.airC=airC;
  const share=1-PRECIPITATION_WATER[Math.round(weatherClamp(type,0,3))]??0,falling=weatherClamp(intensity);
  pack.falling=falling*share*SNOW_FALL_MM_H;
  const rainMmH=falling*(1-share)*RAIN_ON_SNOW_MM_H,open=Math.max(0,sun)*(1-.85*weatherClamp(clouds));
  for(let left=dt;left>0;){
    const h=Math.min(left,3600);left-=h;
    let snowed=0,melting=false;
    for(const band of pack.bands){
      const chill=band.height>0?orographicChillC*weatherClamp((band.height-120)/220):0;
      const t=airC-lapseRateCPerM*band.height-chill,f=snowOrographic(band.height);
      const snowMm=pack.falling*f*h/3600,rainMm=rainMmH*f*h/3600;
      const meltMm=(SNOW_MELT_MM_C_DAY*Math.max(0,t)+SNOW_SUN_MELT_MM_DAY*open*(1.2-.6*pack.fresh)*(t>-2?1:0))*h/DAY_S;
      if(band===pack.bands[0]){snowed=snowMm;melting=t>0;}
      snowBandStep(band,h,t,snowMm,rainMm,meltMm);
    }
    snowFreshen(pack,h,snowed,melting);
  }
  return snowSummary(pack);
}
// The snow the climate leaves on a date: its days lived from a year before, each with the climate's mean and rain for
// that day of the year, the day's air spread about its mean (σ 3.5 °C) so a mild month has its snowy days and a cold one
// its thaws, the share of the rain below half a degree falling as snow and the degree-days above freezing melting it.
const SNOW_DAY_SPREAD_C=3.5;
const normalPdf=x=>Math.exp(-x*x/2)/Math.sqrt(2*Math.PI);
const normalCdf=x=>{const t=1/(1+.2316419*Math.abs(x)),y=1-normalPdf(x)*t*(.31938153+t*(-.356563782+t*(1.781477937+t*(-1.821255978+t*1.330274429))));return x<0?1-y:y;};
export function settleSnowpack(pack,climate,dateMs,{latitude=climate?.latitude??40,place=null,orographicChillC=0,lapseRateCPerM=AIR_LAPSE_C_PER_M}={}){
  for(const band of pack.bands)band.swe=band.depth=band.liquid=0;
  pack.fresh=0;pack.place=place;pack.dateMs=dateMs;
  if(!Number.isFinite(dateMs)||!climate)return snowSummary(pack);
  const s=SNOW_DAY_SPREAD_C;
  for(let k=365;k>0;k--){
    const ms=dateMs-k*DAY_S*1000,mean=climateDayTempC(climate,ms,latitude),rain=climateDayPrecipMm(climate,ms);
    let snowed=0,melting=false;
    for(const band of pack.bands){
      const chill=band.height>0?orographicChillC*weatherClamp((band.height-120)/220):0;
      const t=mean-lapseRateCPerM*band.height-chill,f=snowOrographic(band.height),share=normalCdf((.5-t)/s);
      const degrees=s*normalPdf(t/s)+t*normalCdf(t/s);
      if(band===pack.bands[0]){snowed=rain*f*share;melting=degrees>.5;}
      snowBandStep(band,DAY_S,t,rain*f*share,rain*f*(1-share),SNOW_MELT_MM_C_DAY*degrees);
    }
    snowFreshen(pack,DAY_S,snowed,melting);
  }
  pack.airC=climateDayTempC(climate,dateMs,latitude);pack.falling=0;
  return snowSummary(pack);
}

export function createWeatherState(random=Math.random){
  let time=0,wait=4+random()*4,enabled=false,serial=0,strike=null,settled=false;
  return {time:0,intensity:0,type:0,flash:0,strike:null,event:null,film:0,pool:0,falling:0,
    // The ground as long weather of this kind leaves it: wet through and brimming in rain, dry without.
    // falling: the rain of that weather as water, where it is not yet what the settings give.
    settle(falling=this.falling){settled=true;this.film=falling>.001?1:0;this.pool=falling>.001?Math.min(1,falling*1.2):0;},
    step(dt,settings,listener,sun=0,timeScale=1,stormCell=null){
      dt=weatherClamp(dt,0,.1);time+=dt;this.time=time;this.event=null;
      this.intensity=weatherClamp(settings.rain);this.type=Math.round(weatherClamp(settings.precipitation,0,3));
      this.falling=this.intensity*PRECIPITATION_WATER[this.type];
      if(!settled)this.settle();
      const leafScale=Number.isFinite(timeScale)&&timeScale>1?Math.min(timeScale,3600):1;
      rainLeaves(this,this.falling,dt*leafScale,{sun,clouds:settings.clouds,wind:settings.windSpeed});
      const storm=weatherClamp(settings.thunder),active=storm>.001;
      if(active&&!enabled)wait=4+random()*4;
      enabled=active;
      if(active){
        wait-=dt*storm;
        if(wait<=0){
          let sx,sz,distance,cellSlot=0;
          if(stormCell&&Number.isFinite(stormCell.x)&&Number.isFinite(stormCell.z)&&stormCell.radiusM>200){
            const scatterA=random()*Math.PI*2,scatterR=Math.sqrt(random())*stormCell.radiusM*0.48;
            sx=stormCell.x+Math.cos(scatterA)*scatterR;
            sz=stormCell.z+Math.sin(scatterA)*scatterR;
            distance=Math.max(250,Math.hypot(sx-listener.x,sz-listener.z));
            cellSlot=stormCell.slot??0;
          }else{
            const angle=random()*Math.PI*2;
            distance=250+random()**1.6*3250;
            sx=listener.x+Math.sin(angle)*distance;
            sz=listener.z+Math.cos(angle)*distance;
          }
          const strikeBaseM=stormCell&&Number.isFinite(stormCell.baseM)?stormCell.baseM:weatherClamp(settings.cloudBase??1.5,.3,5)*1000;
          strike={serial:++serial,at:time,distance,delay:distance/343,
            x:sx,z:sz,height:strikeBaseM,slot:cellSlot,
            strength:.65+random()*.35,seed:random()*1000};
          this.event=strike;wait=9+random()*15;
        }
      }else strike=null;
      this.strike=strike;
      this.flash=strike?lightningEnvelope(time-strike.at)*strike.strength/(1+strike.distance/3500):0;
      return this;
    },
  };
}

export function hullRelativeWaterSpeed({speed=0,surge=speed,leeway=0,sway=leeway,currentSurge=0,currentSway=0,currentX=0,currentZ=0,heading=0}={}){
  const u=Number.isFinite(surge)?surge:0,v=Number.isFinite(sway)?sway:0;
  const cu=Number.isFinite(currentSurge)?currentSurge:0,cv=Number.isFinite(currentSway)?currentSway:0;
  const cx=Number.isFinite(currentX)?currentX:0,cz=Number.isFinite(currentZ)?currentZ:0;
  const h=(Number.isFinite(heading)?heading:0)*Math.PI/180;
  const worldAlong=cx*Math.sin(h)-cz*Math.cos(h),worldAcross=cx*Math.cos(h)+cz*Math.sin(h);
  return Math.hypot(u-cu-worldAlong,v-cv-worldAcross);
}

// New GPU contact serials, rather than a timer or wave height, trigger hull slaps.
// Suppress first samples and resets so loading/teleporting cannot play false impacts.
export function createImpactDetector(count=40){
  const bowLimit=Math.min(32,count),serials=new Float32Array(count).fill(-1),modestSerials=new Float32Array(bowLimit).fill(-1);
  let revision=-1;
  return {contact:null,sample(values,boatRevision,{now,staleSeconds=.35}={}){
    let event=null,modestEvent=null,wet=0,pressure=0,closing=0,relativeClosing=null,lastTroughTime=null,impact=0,weight=0,x=0,y=0,z=0,valid=0;
    const reset=revision!==boatRevision;revision=boatRevision;
    const hasModest=values?.length>=(count+bowLimit)*16;
    for(let i=0;i<count;i++){
      const at=i*16,serial=values[at+15],strength=values[at+7];
      if(!Number.isFinite(serial)||!Number.isFinite(strength)||!Number.isFinite(values[at])||!Number.isFinite(values[at+1])||!Number.isFinite(values[at+2]))continue;
      // The eight aft records force the stern wake; they are not bow slams.
      const bow=i<bowLimit,contactWet=weatherClamp(values[at+11]),rise=weatherClamp(values[at+14],-8,8);
      if(bow){
        const force=weatherClamp(values[at+3],0,4),w=force+.03*contactWet;
        wet+=contactWet;pressure+=force;closing=Math.max(closing,Math.max(0,rise));impact=Math.max(impact,Math.max(0,strength));
        x+=values[at]*w;y+=values[at+1]*w;z+=values[at+2]*w;weight+=w;valid++;
      }
      if(bow&&!reset&&serials[i]>=0&&serial>serials[i]&&strength>.10&&strength>(event?.strength??-1))
        event={x:values[at],y:values[at+1],z:values[at+2],strength,closing:Math.max(0,rise),wet:contactWet,kind:'light'};
      serials[i]=serial;
      if(bow&&hasModest){
        const mat=(count+i)*16,mx=values[mat],my=values[mat+1],mz=values[mat+2],mtime=values[mat+3];
        const mpeak=values[mat+4],mclosing=values[mat+5],mwet=weatherClamp(values[mat+6]),mserial=values[mat+7];
        const mage=values[mat+10],mtrough=values[mat+14],mrel=values[mat+15];
        if(Number.isFinite(mrel)&&mrel>-.5)relativeClosing=Math.max(relativeClosing??0,Math.max(0,mrel));
        if(Number.isFinite(mtrough)&&mtrough>=0)lastTroughTime=Math.max(lastTroughTime??-Infinity,mtrough);
        if(!Number.isFinite(mserial))continue;
        if(reset||modestSerials[i]<0||mserial<modestSerials[i]){modestSerials[i]=mserial;continue;}
        if(mserial>modestSerials[i]){
          modestSerials[i]=mserial;
          const age=Number.isFinite(now)&&Number.isFinite(mtime)?Math.max(Number.isFinite(mage)?mage:0,now-mtime):mage;
          if([mx,my,mz,mtime,mpeak,mclosing,age].every(Number.isFinite)&&mpeak>=.045&&mclosing>=.5&&mwet>.25&&age>=-.001&&age<=staleSeconds&&mpeak>(modestEvent?.strength??-1)){
            modestEvent={x:mx,y:my,z:mz,time:mtime,age,strength:mpeak,peakStrength:mpeak,closing:mclosing,peakClosing:mclosing,wet:mwet,probe:i,serial:mserial,kind:'modest'};
          }
        }
      }
    }
    this.contact={revision:boatRevision,reset,wet:valid?wet/valid:0,pressure:valid?pressure/valid:0,closing,
      relativeClosing:relativeClosing??closing,lastTroughTime,impact,position:weight>1e-8?{x:x/weight,y:y/weight,z:z/weight}:null};
    return event&&event.strength>=.18?event:(modestEvent??event);
  }};
}

// One quiet, contact-driven water bed and sparse accents. Contact pressure is
// the renderer's authored forcing, not measured joules or an underside solver.
// The separate underside sampler observes lower-hull exposure/return. Its
// encounter speed gates events; it is not impact pressure or measured energy.
export function createHullAudioState(){
  let time=0,lastContact=-Infinity,revision=null,contact=null,wash=0,quietUntil=0,latched=false,receding=0,lastReturn=null;
  let modestQuietUntil=0,modestLatched=false,modestReceding=0,lastModestEventTime=-Infinity,returnQuietUntil=0;
  return {
    contact(value){
      if(!value||!Number.isFinite(value.pressure)||!Number.isFinite(value.wet))return false;
      if(value.reset||revision!==value.revision){
        latched=false;receding=0;quietUntil=time+1;
        modestLatched=false;modestReceding=0;modestQuietUntil=time+1;lastModestEventTime=-Infinity;returnQuietUntil=0;
      }else if(Number.isFinite(value.lastTroughTime)&&value.lastTroughTime>lastModestEventTime+.12&&time>=returnQuietUntil){
        modestLatched=false;
      }
      revision=value.revision;contact=value;lastContact=time;return true;
    },
    underside(event){
      if(event?.kind!=='underside-reentry'||!(event.closing>1.25)||!(event.age>=0&&event.age<=.35))return false;
      if(![event.x,event.y,event.z,event.closing].every(Number.isFinite))return false;
      if(![event.epoch,event.probe,event.serial].every(Number.isInteger)||event.probe<0||event.probe>=10)return false;
      const key=[event.epoch,event.probe,event.serial].join(':');if(key===lastReturn)return false;
      lastReturn=key;latched=true;receding=0;quietUntil=Math.max(quietUntil,time+3.2);
      modestLatched=true;modestReceding=0;returnQuietUntil=Math.max(returnQuietUntil,time+3.2);modestQuietUntil=Math.max(modestQuietUntil,returnQuietUntil);
      // Listening rejected the available crash candidates. Continue the wash
      // and suppress a coincident light splash, without substituting a sound.
      return true;
    },
    update(dt,options={}){
      dt=weatherClamp(dt,0,.1);time+=dt;
      const fresh=contact&&time-lastContact<1,wet=fresh?weatherClamp(contact.wet):.8;
      const pressure=fresh?weatherClamp(contact.pressure,0,2):0,closing=fresh?weatherClamp(contact.closing/3):0;
      const flow=weatherClamp(hullRelativeWaterSpeed(options)/5);
      const target=weatherClamp(.32*Math.sqrt(flow)*Math.sqrt(wet)+.17*Math.sqrt(pressure)*wet+.08*closing*wet,0,.48);
      wash+=(target-wash)*(1-Math.exp(-dt/(target>wash ? .22 : 1.05)));
      // A new serial at the next bow station can still be the same passing wave.
      // Rearm only after its pressure/rise recedes, rather than every half second.
      if(fresh&&contact.closing<.24&&contact.impact<.09)receding+=dt;else receding=0;
      if(receding>.45)latched=false;
      const faceClosing=fresh&&Number.isFinite(contact.relativeClosing)?contact.relativeClosing:fresh?contact.closing:0;
      if(fresh&&faceClosing<.22&&time>=returnQuietUntil)modestReceding+=dt;else modestReceding=0;
      if(modestReceding>.10)modestLatched=false;
      return {wash,fresh,position:contact?.position??null};
    },
    impact(event){
      if(!event||!Number.isFinite(event.strength)||![event.x,event.y??0,event.z].every(Number.isFinite))return null;
      if(event.kind==='modest'){
        const closing=event.closing,peakClosing=event.peakClosing??closing,peakStrength=event.peakStrength??event.strength;
        if(![closing,peakClosing,peakStrength].every(Number.isFinite)||peakStrength<.045||closing<.5||peakClosing<closing)return null;
        if(event.age!==undefined&&(!Number.isFinite(event.age)||event.age<-.001||event.age>.35))return null;
        if(event.time!==undefined&&!Number.isFinite(event.time))return null;
        if(time<modestQuietUntil||time<returnQuietUntil||modestLatched)return null;
        const strength=weatherClamp(peakStrength/1.2);
        modestLatched=true;modestReceding=0;lastModestEventTime=Number.isFinite(event.time)?event.time:time;
        modestQuietUntil=time+.65+strength*.35;
        return {id:'hull-slap',gain:.018+.038*Math.sqrt(strength),rate:.96,
          position:{x:event.x,y:event.y??0,z:event.z},time:event.time??time,
          peakStrength,peakClosing,
          options:{duration:.44,attack:.014,release:.18,lowpassHz:1950,highpassHz:110},kind:'modest'};
      }
      if(event.strength<.18||time<quietUntil||(event.kind&&event.kind!=='light')||latched)return null;
      const strength=weatherClamp(event.strength/3.5);
      latched=true;receding=0;quietUntil=time+1.4+strength*.8;
      modestLatched=true;modestReceding=0;modestQuietUntil=Math.max(modestQuietUntil,quietUntil);
      return {id:'hull-slap',gain:.027+.055*Math.sqrt(strength),rate:.93,position:event,
        options:{duration:.46,attack:.018,release:.20,lowpassHz:1800,highpassHz:90},kind:'light'};
    },
    reset(){
      lastContact=-Infinity;revision=null;contact=null;wash=0;quietUntil=time+1;latched=false;receding=0;lastReturn=null;
      modestQuietUntil=time+1;modestLatched=false;modestReceding=0;lastModestEventTime=-Infinity;returnQuietUntil=0;
    },
  };
}

// Acoustic severity only: these contacts do not measure timber stress, force or
// joules. One shared clock prevents a contact groan and motion creak stacking.
export function createTimberAudioState(random=Math.random){
  let time=0,nextCreak=4,revision=null,contact=null,lastContact=-Infinity,settleUntil=1,episode=false,receding=0,epoch=-1;
  const serials=new Float64Array(10).fill(-1);
  function reset(nextRevision=null){
    revision=nextRevision;contact=null;lastContact=-Infinity;settleUntil=time+1;nextCreak=time+4;
    episode=false;receding=0;epoch=-1;serials.fill(-1);
  }
  function fresh(){return contact&&time-lastContact<=.35&&time>=settleUntil;}
  function emit(gain,position,contactDriven){
    if(time<nextCreak)return null;
    nextCreak=time+5+weatherClamp(random())*7;
    return {id:'timber-creak',gain,position,rate:contactDriven ? .90+weatherClamp(random())*.08 : .92+weatherClamp(random())*.15,
      spatial:contactDriven,options:contactDriven?{duration:4,attack:.025,release:.3}:{}};
  }
  function encounter(severity,event){
    if(!fresh()||episode)return null;
    // Consume even during cooldown: an old wave must not play belatedly when
    // the preceding periodic/contact creak finishes, nor once per hull probe.
    episode=true;receding=0;
    return emit(.10+.18*Math.sqrt(weatherClamp(severity)),event,true);
  }
  return {
    contact(value){
      if(!value||!Number.isFinite(value.revision)||!Number.isFinite(value.pressure)||!Number.isFinite(value.wet)
        ||!Number.isFinite(value.closing)||!Number.isFinite(value.impact))return false;
      if(value.reset||revision!==value.revision)reset(value.revision);
      contact=value;lastContact=time;return true;
    },
    impact(event){
      // Waterline strength is authored spray severity; require actual positive
      // encounter rate as well. Ordinary quiet water slaps remain unchanged.
      if(event?.kind!=='light'||!(event.strength>=.8)||!(event.closing>1.25)||!(event.wet>.4)
        ||![event.x,event.y,event.z,event.strength,event.closing,event.wet].every(Number.isFinite)
        ||(event.age!==undefined&&!(event.age>=0&&event.age<=.35))
        ||(event.revision!==undefined&&event.revision!==revision)||!(contact?.wet>0))return null;
      return encounter(event.strength/3.5,event);
    },
    underside(event){
      if(event?.kind!=='underside-reentry'||!(event.closing>1.25)||!(event.age>=0&&event.age<=.35)
        ||![event.x,event.y,event.z,event.closing].every(Number.isFinite)
        ||![event.epoch,event.probe,event.serial].every(Number.isInteger)||event.probe<0||event.probe>=serials.length
        ||event.revision!==revision||event.epoch<epoch||!fresh())return null;
      if(event.epoch!==epoch){epoch=event.epoch;serials.fill(-1);}
      if(event.serial<=serials[event.probe])return null;
      serials[event.probe]=event.serial;
      return encounter(event.closing/5,event);
    },
    update(dt,{strain=0,position=null,revision:currentRevision=revision,audible=true}={}){
      time+=weatherClamp(dt,0,.1);
      if(currentRevision!==revision)reset(currentRevision);
      if(fresh()&&contact.closing<.24&&contact.impact<.09)receding+=weatherClamp(dt,0,.1);else receding=0;
      if(receding>.45)episode=false;
      if(!audible||!Number.isFinite(strain)||strain<=.055||!position||![position.x,position.z].every(Number.isFinite))return null;
      return emit(weatherClamp(strain*.7,.08,.32),position,false);
    },
    reset,
  };
}

export function weatherAudioLevels({wind=0,speed=0,leeway=0,currentSurge=0,currentSway=0,currentX=0,currentZ=0,heading=0,intensity=0,type=0,ship=1}){
  const w=weatherClamp(wind/24),heavy=weatherClamp((w-.35)/.65),r=weatherClamp(intensity);
  const flow=hullRelativeWaterSpeed({speed,leeway,currentSurge,currentSway,currentX,currentZ,heading});
  return {'wind-steady':.48*Math.sqrt(w)*(1-.65*heavy),'wind-strong':.55*heavy,
    'hull-wash':.4*weatherClamp(flow/5)*ship,
    'rain-light':type===0?.5*Math.sqrt(r)*(1-r*.8):0,'rain-heavy':type===0?.65*r*r:0,
    'sleet-deck':type===2?.5*r*ship:0,'hail-deck':type===3?.6*r*ship:0};
}
