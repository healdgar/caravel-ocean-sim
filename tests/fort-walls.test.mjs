// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// A port's works stand clear of each other and of its waterfront, and a bastion's guns open on its faces and flanks,
// never where a curtain joins it. The works are its board's (js/old-world-board.js), built of the city's types.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {generateProceduralCoastalPack} from '../js/coastal-world.js';
import {BAKED_BOARDS} from '../js/board-model.js';
import {registerBakedBoard} from '../js/old-world.js';
import {depthInOutline,portCircuitBuildings,portWorkBuildings,portWorkOfPiece} from '../js/fort-plan.js';
import {createFortGarrison} from '../js/crew.js';
import {CITY_BATTERY,CITY_BUILDING_TYPES,CITY_CORNER_BASTION,CITY_CURTAIN,CITY_GATE,CITY_TYPE,CITY_TYPED_FLOATS,cityCornerBastionPlan,cityCornerBastionType,cityFamilyOf} from '../js/old-world-buildings.js';

// Boards that stand more than one work.
const WORKED=['havana:1600','san-juan:1550'];

function upsampleSurvey(survey,n){
  const sN=Math.round(Math.sqrt(survey.length)),out=new Float32Array(n*n);
  for(let j=0;j<n;j++){
    const sy=j/(n-1)*(sN-1),y0=Math.min(sN-2,Math.floor(sy)),ty=sy-y0;
    for(let i=0;i<n;i++){
      const sx=i/(n-1)*(sN-1),x0=Math.min(sN-2,Math.floor(sx)),tx=sx-x0;
      const a=survey[y0*sN+x0],b=survey[y0*sN+x0+1],c=survey[(y0+1)*sN+x0],d=survey[(y0+1)*sN+x0+1];
      out[j*n+i]=(a*(1-tx)+b*tx)*(1-ty)+(c*(1-tx)+d*tx)*ty;
    }
  }
  return out;
}
// A port laid on its board, on the ground the board was founded on.
const packs=new Map();
function boardPack(key){
  if(!packs.has(key)){
    const baked=JSON.parse(readFileSync(new URL('../'+BAKED_BOARDS[key],import.meta.url),'utf8'));
    const region={...baked.region,size:257,biomeSize:64,albedoSize:64,vegetationCandidates:100,year:baked.year};
    registerBakedBoard(baked);
    packs.set(key,generateProceduralCoastalPack(region,{},upsampleSurvey(baked.survey,region.size)));
  }
  return packs.get(key);
}

test('every work stands its line, its guns and its gate, and is struck through its own types',{timeout:300000},()=>{
  for(const key of WORKED){
    const {port}=boardPack(key),buildings=portWorkBuildings(port);
    assert.ok(port.works.length>=2,`${key} stands ${port.works.length} works`);
    assert.equal(buildings.length,port.works.length,`${key}: every work is armed`);
    for(const {work,trace} of buildings){
      assert.ok(work.outline.length>=4&&work.guns.length>=1,`${key}: ${work.name}`);
      assert.ok(work.types[1]>work.types[0],`${key}: ${work.name} is built of types`);
      for(const gun of work.guns)assert.ok(gun.piece>=work.types[0]&&gun.piece<work.types[1],`${key}: ${work.name}'s gun is one of its own types`);
      // Its gate is in its back, away from the water its front looks at.
      assert.ok(trace.gate.nz>0,`${key}: ${work.name}'s gate opens landward`);
    }
  }
});

test('a walled seat\'s watch keeps its walls: a lookout on each tower\'s crown and over each gate, guards at its passage',{timeout:300000},()=>{
  const {port,city}=boardPack('lisbon:1550'),circuits=portCircuitBuildings(port);
  assert.deepEqual(circuits.map((c)=>c.work.kind),['town','castle','citadel'],'the town\'s wall, its castle\'s and its citadel\'s');
  const family={crown:'WALL_TOWER','gate-roof':'GATE','gate-portal':'GATE',bastion:'BASTION'};
  for(const {work} of circuits){
    assert.equal(work.posts[0].kind,'gate-roof',`${work.kind}: its gates are kept first`);
    for(const post of work.posts){
      // Each on the type it stands on, one of its circuit's own, of the kind that post is kept on.
      assert.ok(post.piece>=work.types[0]&&post.piece<work.types[1],`${work.kind}: a ${post.kind} on its own stone`);
      const id=city.typedTypes[post.piece],T=CITY_BUILDING_TYPES[id],o=post.piece*CITY_TYPED_FLOATS;
      assert.equal(cityFamilyOf(id),cityFamilyOf(CITY_TYPE[family[post.kind]]),`${work.kind}: a ${post.kind} on a ${T.name}`);
      assert.equal(portWorkOfPiece(port,post.piece)?.work,work,'its stone struck reaches its men');
      const floor=city.typed[o+1],c=Math.cos(city.typed[o+3]),s=Math.sin(city.typed[o+3]),dx=post.x-city.typed[o],dz=post.z-city.typed[o+2],px=dx*c-dz*s,pz=dx*s+dz*c;
      const within=Math.abs(px)<=T.width/2&&Math.abs(pz)<=T.length/2;
      if(post.kind==='gate-portal'){
        // Before the passage, on its ground, outside the circuit.
        assert.ok(!within&&Math.abs(post.y-floor)<1e-3,`${work.kind}: a gate guard at ${px.toFixed(1)},${pz.toFixed(1)}`);
        // Across its wall's line from the circuit's middle.
        const mz=(work.x-city.typed[o])*s+(work.z-city.typed[o+2])*c;
        assert.ok(pz*mz<0&&Math.abs(pz)>=CITY_GATE.thick/2,`${work.kind}: the guard stands outside the gate`);
      }else{
        // On its walk: a crown's and a gate's within their parapets, a bastion's on its deck.
        assert.ok(within,`${work.kind}: a ${post.kind} at ${px.toFixed(1)},${pz.toFixed(1)} on a ${T.width} m ${T.name}`);
        assert.ok(Math.abs(post.y-(floor+T.height-(post.kind==='bastion'?0:0.9)))<1e-3,`${work.kind}: a ${post.kind} at its walk`);
      }
    }
  }
  // Manned from the model's roll, after the works and alongside them, in its order.
  const garrison=createFortGarrison(port),roll=port.watch.men;
  assert.ok(garrison.soldiers.length>=40,`${garrison.soldiers.length} posts`);
  assert.deepEqual(garrison.soldiers.map((s)=>s.soul.id),roll.slice(0,garrison.soldiers.length).map((one)=>one.id),'the roll\'s men, in its order');
  assert.ok(garrison.soldiers.filter((s)=>s.stationKind==='crown'||s.stationKind==='gate-roof').length>=4,'lookouts aloft');
  assert.ok(garrison.soldiers.some((s)=>s.buildingPrefabId==='city_castle_wall'),'and on the castle\'s walls');
});

test('a port with two works keeps them apart, and its waterfront stands clear of both',{timeout:300000},()=>{
  let pairs=0;
  for(const key of WORKED){
    const {port}=boardPack(key);
    for(const a of port.works)for(const b of port.works){
      if(a===b)continue;
      pairs++;
      for(const [x,z] of a.outline)assert.ok(depthInOutline(b.outline,x,z)<=0,`${key}: ${a.name} stands inside ${b.name}`);
    }
    for(const w of port.waterfront)for(const work of port.works){
      assert.ok(depthInOutline(work.outline,w.x,w.z)<=0,`${key}: a ${w.kind} stands within ${work.name}`);
    }
  }
  assert.ok(pairs>0,'some port has two works');
});

test('a bastion\'s guns open on its faces and flanks, never where a curtain joins it or at its salient',()=>{
  for(const bays of CITY_CORNER_BASTION.faces)for(const height of CITY_CORNER_BASTION.heights){
    const T=CITY_BUILDING_TYPES[cityCornerBastionType(bays,height)],{F,s}=cityCornerBastionPlan(bays),t=CITY_CURTAIN.thick/2;
    assert.ok(T.guns.length>=4,`${T.name}: a gun to each flank and its faces`);
    // Where each flank leaves the curtain's outer face, and the salient.
    for(const [x,z] of [[F,-t],[-t,F],[-s,-s]]){
      for(const gun of T.guns)assert.ok(Math.hypot(gun.x-x,gun.z-z)>CITY_BATTERY.embrasure,`${T.name}: a gun at ${gun.x.toFixed(1)},${gun.z.toFixed(1)} opens at ${x.toFixed(1)},${z.toFixed(1)}`);
    }
  }
});
