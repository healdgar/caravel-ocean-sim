import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {createWeatherState,lightningEnvelope,createImpactDetector,weatherAudioLevels,STORM_WEATHER,rainLeaves,cloudFieldSky,boardSky,BOARD_SKY,PRECIPITATION_WATER,climateAirTempC,climateDayTempC,precipitationAt,createSnowpack,stepSnowpack,settleSnowpack,serializeSnowpack,restoreSnowpack,freshSnowDensity,SNOW_BANDS_M} from '../js/weather-state.js';
import {estimateLocalClimateProfile} from '../js/coastal-world.js';
import {easeSky,weatherEaseSeconds} from '../js/voyage/passage.js';
import {SOUND_ASSETS} from '../js/audio-assets.js';

test('storm events have bounded flashes, natural spacing and distance-delayed thunder',()=>{
  const w=createWeatherState(()=>.5),events=[],camera={x:20,z:40};
  for(let i=0;i<12000;i++){
    w.step(1/60,STORM_WEATHER,camera);assert.ok(w.flash>=0&&w.flash<=1);
    if(w.event)events.push({...w.event});
  }
  assert.ok(events.length>=6&&events.length<14);
  for(let i=0;i<events.length;i++){
    const e=events[i];assert.ok(Math.abs(Math.hypot(e.x-camera.x,e.z-camera.z)-e.distance)<1e-9);
    assert.equal(e.delay,e.distance/343);assert.ok(e.delay>.7);
    if(i)assert.ok(e.at-events[i-1].at>9);
  }
  assert.equal(lightningEnvelope(-1),0);assert.equal(lightningEnvelope(1),0);
  w.step(.1,{rain:0,thunder:0},camera);assert.equal(w.flash,0);assert.equal(w.event,null);
  for(let i=0;i<100;i++)w.step(.1,{rain:0,thunder:0},camera);
  assert.equal(w.strike,null);
});

test('weather clamps bad inputs, follows elapsed seconds and never catches up a long pause',()=>{
  const a=createWeatherState(()=>.5),b=createWeatherState(()=>.5),p={rain:50,precipitation:9,thunder:0};
  for(let i=0;i<60;i++)a.step(1/60,p,{x:0,z:0});
  for(let i=0;i<30;i++)b.step(1/30,p,{x:0,z:0});
  assert.ok(Math.abs(a.time-b.time)<1e-10);assert.equal(a.intensity,1);assert.equal(a.type,3);
  a.step(100,p,{x:0,z:0});assert.ok(a.time<1.11);
  a.step(NaN,{rain:NaN,precipitation:NaN},{x:0,z:0});assert.equal(a.intensity,0);assert.equal(a.type,0);
});

test('hull sounds follow new GPU contact events, not persistent pressure or resets',()=>{
  const detect=createImpactDetector(2),v=new Float32Array(32);
  v[7]=1;v[15]=3;assert.equal(detect.sample(v,1),null);
  assert.equal(detect.sample(v,1),null);
  v[15]++;assert.equal(detect.sample(v,1).strength,1);
  v[23]=2;v[31]++;v[15]++;assert.equal(detect.sample(v,1).strength,2);
  v[15]++;assert.equal(detect.sample(v,2),null);
  v[15]=v[31]=0;assert.equal(detect.sample(v,2),null);
  v[15]=1;assert.equal(detect.sample(v,2).strength,1);
});

test('audio layers follow wind, sternway, precipitation type and proximity',()=>{
  assert.ok(Object.values(weatherAudioLevels({})).every(v=>v===0));
  const light=weatherAudioLevels({wind:8,speed:2,intensity:.2}),heavy=weatherAudioLevels({wind:28,speed:-2,intensity:1});
  assert.ok(heavy['wind-strong']>light['wind-strong']);assert.ok(heavy['rain-heavy']>light['rain-heavy']);
  assert.equal(heavy['hull-wash'],light['hull-wash']);
  const snow=weatherAudioLevels({wind:8,intensity:1,type:1});
  for(const id of ['rain-light','rain-heavy','sleet-deck','hail-deck'])assert.equal(snow[id],0);
  assert.equal(weatherAudioLevels({intensity:1,type:3,ship:0})['hail-deck'],0);
  assert.ok(weatherAudioLevels({intensity:1,type:2})['sleet-deck']>0);
});

test('only the twelve selected assets ship, with matching provenance and safe local paths',async()=>{
  const records=JSON.parse(await readFile(new URL('../assets/audio/provenance.json',import.meta.url)));
  assert.equal(records.length,12);assert.equal(Object.keys(SOUND_ASSETS).length,12);
  assert.ok(!SOUND_ASSETS['hull-slam']);assert.ok(!SOUND_ASSETS['snow-contact']);
  for(const record of records){
    const asset=SOUND_ASSETS[record.id];assert.match(asset.url,/^assets\/audio\/[a-z-]+\.mp3$/);
    const bytes=await readFile(new URL('../'+asset.url,import.meta.url));
    assert.equal(createHash('sha256').update(bytes).digest('hex'),record.sha256);
    assert.equal(asset.seconds,record.seconds);assert.equal(asset.loop,record.loop);
  }
});

test('rain films a dry surface in a minute or two, pools it once wet, and sun and wind dry it again',()=>{
  const ground={film:0,pool:0};
  for(let t=0;t<90;t+=.1)rainLeaves(ground,1,.1,{sun:.2,clouds:.95,wind:6});
  assert.ok(ground.film>.85,`a downpour wets the ground in a minute and a half (${ground.film})`);
  assert.ok(ground.pool>0&&ground.pool<.5,`the hollows have begun to fill (${ground.pool})`);
  for(let t=0;t<600;t+=.1)rainLeaves(ground,1,.1,{sun:.2,clouds:.95,wind:6});
  assert.ok(ground.pool>.9,`ten minutes of downpour brims them (${ground.pool})`);
  const wet={...ground};
  for(let t=0;t<45;t+=.1)rainLeaves(ground,0,.1,{sun:.8,clouds:.2,wind:8});
  assert.ok(ground.film<wet.film*.6&&ground.film>.1,`sun and wind dry the film over minutes, not at once (${ground.film})`);
  assert.ok(ground.pool>ground.film,'standing water outlasts the film');
  for(let t=0;t<255;t+=.1)rainLeaves(ground,0,.1,{sun:.8,clouds:.2,wind:8});
  assert.ok(ground.film<.01&&ground.pool<.1,`five minutes of sun and wind visibly dry film (${ground.film}) and pools (${ground.pool})`);
  for(let t=0;t<600;t+=.1)rainLeaves(ground,0,.1,{sun:.8,clouds:.2,wind:8});
  assert.equal(ground.film,0,'long clear weather dries film cleanly to zero');
  assert.equal(ground.pool,0,'long clear weather dries pools cleanly to zero');
  const shower={film:0,pool:0};
  for(let t=0;t<90;t+=.1)rainLeaves(shower,.2,.1);
  assert.ok(shower.film<wet.film,'a shower wets more slowly than a downpour');
  assert.equal(PRECIPITATION_WATER[1],0,'snow leaves no film while it falls');
});

test('weather settles the ground as its own kind leaves it, then steps the film from the settings',()=>{
  const w=createWeatherState(()=>.5);
  w.step(1/60,{rain:.8,precipitation:0,thunder:0,clouds:.9},{x:0,z:0});
  assert.ok(w.film>.99&&w.pool>.9,'a page that opens in rain opens on wet ground');
  const d=createWeatherState(()=>.5);
  d.step(1/60,{rain:0,precipitation:0,thunder:0},{x:0,z:0});
  assert.equal(d.film,0);
  d.settle(.55);
  assert.equal(d.film,1,'settled to a rain not yet in the settings');
  const s=createWeatherState(()=>.5);
  s.step(1/60,{rain:1,precipitation:1,thunder:0},{x:0,z:0});
  assert.equal(s.falling,0,'snow is no water on the ground');
});

test('rain brings its own deck of cloud, and any sky reaches the cloud field in coarse steps',()=>{
  const dry=cloudFieldSky({clouds:.3,rain:0,cloudBase:1.5,cloudDepth:2,cloudDensity:1,cloudAnvil:.2,haze:1.2},{});
  assert.deepEqual([dry.clouds,dry.cloudBase,dry.cloudDepth,dry.cloudDensity,dry.cloudAnvil,dry.haze],[.3,1.5,2,1,.2,1.2],'values on the controls\' own steps pass unchanged');
  const out={},sky=cloudFieldSky({clouds:.3,rain:.5,cloudBase:1.5,cloudDepth:2,cloudDensity:1},out);
  assert.equal(sky,out);
  assert.ok(sky.clouds>=.85&&sky.cloudBase<=.95&&sky.cloudDepth>=3&&sky.cloudDensity>=1.4,JSON.stringify(sky));
  const keys=s=>[s.clouds,s.cloudBase,s.cloudDepth,s.cloudDensity,s.cloudAnvil,s.haze];
  assert.deepEqual(keys(cloudFieldSky({clouds:.3,rain:.503,cloudBase:1.5,cloudDepth:2,cloudDensity:1},{})),keys(sky),'a slowly rising rain moves the deck a step at a time');
  const easing=keys(cloudFieldSky({clouds:.4012,rain:0,cloudBase:1.5013,cloudDepth:2.004,cloudDensity:1.002,cloudAnvil:.2004,haze:1.2101},{}));
  assert.deepEqual(easing,keys(cloudFieldSky({clouds:.4031,rain:0,cloudBase:1.5091,cloudDepth:2.011,cloudDensity:1.009,cloudAnvil:.2031,haze:1.2161},{})),'a dry sky easing by small amounts holds its step');
  assert.equal(cloudFieldSky({clouds:.5},{}).haze,undefined,'an unset haze stays unset');
});

test('the board\'s day sets the sky over its port, its rain or snow by the air',()=>{
  for(const day of Object.keys(BOARD_SKY))assert.ok(boardSky(day,10),day);
  assert.equal(boardSky('fog'),null);
  assert.equal(boardSky('clear',10).rain,0);
  assert.ok(boardSky('rain',10).rain>0&&boardSky('storm',10).thunder>0);
  assert.equal(boardSky('snow',11).precipitation,0,'a Lisbon winter rains');
  assert.equal(boardSky('snow',2).precipitation,2,'near freezing it sleets');
  assert.equal(boardSky('snow',-6).precipitation,1,'a hard winter snows');
  assert.equal(boardSky('storm',-3).precipitation,1,'a storm in a frost is a blizzard');
  assert.equal(boardSky('rain',-1).precipitation,1,'a cold rain day snows');
  assert.equal(boardSky('overcast',-8).precipitation,0,'a dry day drops nothing');
  const P={clouds:.2,rain:0,windSpeed:7};
  const moved=easeSky(P,boardSky('storm',10),1);
  assert.ok(moved>0&&P.rain===BOARD_SKY.storm.rain&&P.windSpeed===7,'the sky eases, the wind is left to the sea');
  assert.ok(weatherEaseSeconds(1)>weatherEaseSeconds(600)&&weatherEaseSeconds(1e9)===1.5);
});

const LISBOA=estimateLocalClimateProfile(38.71,-9.14),QUEBEC=estimateLocalClimateProfile(46.81,-71.21);
const at=(date)=>Date.parse(date+'T12:00:00Z');

test('the air follows the climate\'s months and the sun\'s hour',()=>{
  assert.equal(QUEBEC.monthlyTempC.length,12);assert.equal(QUEBEC.monthlyPrecipMm.length,12);
  const jan=climateDayTempC(QUEBEC,at('1600-01-16')),jul=climateDayTempC(QUEBEC,at('1600-07-16'));
  assert.ok(Math.abs(jan-QUEBEC.monthlyTempC[0])<.6&&Math.abs(jul-QUEBEC.monthlyTempC[6])<.6,'mid-month is the month\'s mean');
  const {monthlyTempC,...waveOnly}=QUEBEC;
  assert.ok(Math.abs(climateDayTempC(waveOnly,at('1600-07-19'))-QUEBEC.warmestMonthTempC)<.3,'a climate of extremes alone is warmest in late July');
  // Québec is 71° west: its sun's afternoon falls near 20:00 UTC, its dawn near 10:00 UTC.
  const afternoon=climateAirTempC(QUEBEC,Date.parse('1600-07-16T19:45:00Z'),{clouds:0}),dawn=climateAirTempC(QUEBEC,Date.parse('1600-07-16T07:45:00Z'),{clouds:0});
  assert.ok(afternoon-dawn>8,`a clear day swings (${(afternoon-dawn).toFixed(1)} °C)`);
  const grey=climateAirTempC(QUEBEC,Date.parse('1600-07-16T19:45:00Z'),{clouds:1})-climateAirTempC(QUEBEC,Date.parse('1600-07-16T07:45:00Z'),{clouds:1});
  assert.ok(grey<(afternoon-dawn)/2,'an overcast holds the day\'s warmth level');
  assert.deepEqual([precipitationAt(-4),precipitationAt(1.5),precipitationAt(6)],[1,2,0],'snow, sleet, rain');
});

test('snow lies by the climate and the day, settles, and melts',()=>{
  assert.ok(freshSnowDensity(-12)<75&&Math.abs(freshSnowDensity(0)-119.2)<.1,'fresh snow is light in the cold');
  const lisboa=settleSnowpack(createSnowpack(),LISBOA,at('1600-02-01'));
  assert.equal(lisboa.bands[0].depth,0,'Lisbon\'s streets are never white');
  const quebec=settleSnowpack(createSnowpack(),QUEBEC,at('1600-02-15'));
  assert.ok(quebec.bands[0].depth>.3&&quebec.bands[0].depth<1.2,`Québec lies under snow in February (${quebec.bands[0].depth.toFixed(2)} m)`);
  assert.ok(quebec.bands.every((b,k)=>k===0||b.depth>=quebec.bands[k-1].depth),'deeper the higher the ground');
  assert.ok(quebec.bands[0].swe/quebec.bands[0].depth>150,'a winter\'s snow has settled');
  assert.equal(settleSnowpack(createSnowpack(),QUEBEC,at('1600-07-15')).bands[0].depth,0,'its summers are bare');
  assert.deepEqual(SNOW_BANDS_M,[0,400,1000,2000]);
  assert.ok(Math.abs(quebec.depthAt(700)-(quebec.bands[1].depth+quebec.bands[2].depth)/2)<1e-12,'heights between bands take their share');

  // Six hours of a board's snowy day in a frost: a hand's breadth of new snow, light and fresh; a mild day melts it.
  const pack=createSnowpack();
  stepSnowpack(pack,6*3600,{airC:-3,intensity:.5,type:1,clouds:.92});
  const fell=pack.bands[0];
  assert.ok(Math.abs(fell.swe-9)<.05,'1.5 mm of water an hour for six hours');
  assert.ok(fell.depth>.07&&fell.depth<.12&&pack.fresh>.9,`fresh fallen (${(fell.depth*100).toFixed(1)} cm)`);
  assert.equal(pack.falling,1.5);
  const before=fell.depth;
  stepSnowpack(pack,3*86400,{airC:-6,clouds:.5});
  assert.ok(fell.depth<before&&fell.swe===9,'it settles without losing water');
  assert.ok(pack.fresh<.7,'and greys');
  stepSnowpack(pack,86400,{airC:7,sun:.5,clouds:.2});
  assert.equal(fell.depth,0,'a day at 7 °C melts it');
  // Rain on cold ground does not lie; snow at 20 °C melts as it lands.
  const warm=createSnowpack();stepSnowpack(warm,3600,{airC:20,intensity:1,type:1});
  assert.equal(warm.bands[0].depth,0);
  const rained=createSnowpack();stepSnowpack(rained,3600,{airC:-2,intensity:1,type:0});
  assert.equal(rained.bands[0].depth,0);
  // The pace does not change what lies: six hours of a heavy fall stepped frame by frame at the game's own clock (60 fps)
  // leave the pack one six-hour step leaves, on bare ground as on the hills; a thin fall that melts as it lands lies on neither.
  for(const sky of [{airC:-5,intensity:1,type:1,clouds:1},{airC:.2,intensity:.3,type:1,sun:.6,clouds:.4}]){
    const framed=createSnowpack(),whole=createSnowpack();
    for(let i=0;i<6*3600*60;i++)stepSnowpack(framed,1/60,sky);
    stepSnowpack(whole,6*3600,sky);
    framed.bands.forEach((b,k)=>{
      assert.ok(Math.abs(b.swe-whole.bands[k].swe)<.01*Math.max(1,whole.bands[k].swe),`band ${k}: ${b.swe} mm by frames, ${whole.bands[k].swe} whole`);
      assert.ok(Number.isFinite(b.depth)&&Number.isFinite(b.liquid));
    });
    if(sky.airC<0)assert.ok(framed.bands[0].swe>17,'a sea-level fall lies when stepped by frames');
  }

  // A career keeps its snow through JSON, and a broken or foreign keeping leaves the pack as it was.
  quebec.place='land:quebec';
  const kept=JSON.parse(JSON.stringify(serializeSnowpack(quebec))),back=createSnowpack();
  assert.ok(restoreSnowpack(back,kept));
  assert.equal(back.place,'land:quebec');assert.equal(back.dateMs,quebec.dateMs);
  assert.ok(Math.abs(back.depthAt(0)-quebec.depthAt(0))<1e-4&&Math.abs(back.bands[3].swe-quebec.bands[3].swe)<.01);
  for(const bad of [null,{},{...kept,bands:kept.bands.slice(1)},{...kept,bands:kept.bands.map(()=>[1,-1,0])},{...kept,place:3}]){
    assert.equal(restoreSnowpack(back,bad),false);
  }
  assert.equal(back.place,'land:quebec','left as it was');
});
