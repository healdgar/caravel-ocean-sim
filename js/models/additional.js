// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Independent authored reconstructions. Reference measurements retain their
// subject/convention; neither reported tonnage nor hull depth supplies mass/draft.
import {deepFreeze} from '../rig-definition.js';
import {prepareHullLoft,hullLoftWidth,hullLoftDeck,hullLoftSheer} from '../hull-loft.js';

const additionalStations=[-6,-5.7,-5.1,-4.2,-3,-1.5,0,1.5,3,4.2,5.1,5.7,6];
// entryV sets how far the lower topside falls in below the waterline at each
// station, which makes V sections at the ends. flare sets the breadth above the
// deck, so the bow opens out to the rail while the sides amidships tumble home.
function additionalProfile({draft,deck,waterline,deckWidths,bottomWidths,entryV,flare,sheerFore,sheerAft,bowRake,sternRake,stemTop}){
  const levels=[-draft,-draft*.7,-draft*.3,0,deck,deck+.65,Math.max(deck+1.4,2.4)];
  const sections=[waterline.map(()=>0),bottomWidths,waterline.map((w,i)=>w*entryV[i]),waterline,deckWidths,deckWidths.map((w,i)=>w*flare[i]),deckWidths.map((w,i)=>w*flare[i]*.88/.94)];
  return prepareHullLoft({stations:additionalStations,levels,sections,deck,sheerFore,sheerAft,bowRake,sternRake,stemTop});
}
function additionalSquare(id,name,mast,y,z,headWidth,footWidth,footY,belly=.22){
  return {id,name,mast,controlGroup:['fore','main','mizzen'][mast],kind:'square',pivot:[0,y,z],
    corners:[[-headWidth/2,y,z],[headWidth/2,y,z],[footWidth/2,footY,z],[-footWidth/2,footY,z]],belly,braceLimit:.4};
}
// Ming Fu-Chuan & Nanyang balanced bamboo-battened lugsail: asymmetric fore-and-aft wing (26% forward of mast,
// 74% aft), steeply peaked head yard, convex curved aft leech roach, horizontal fanning bamboo battens & foot boom.
function additionalJunkLug(id,name,mast,mastZ,{zFore,zAft,throatY,peakY,footForeY,footAftY,xOff=.15,belly=.52,leechRoach=.48,battens=5}){
  return {id,name,mast,controlGroup:['fore','main','mizzen'][mast],kind:'gaff',pivot:[0,(throatY+peakY)*.5,mastZ],
    corners:[[xOff,throatY,zFore],[xOff,peakY,zAft],[xOff,footAftY,zAft-.12],[xOff,footForeY,zFore+.08]],
    camberAxis:[1,0,0],hingeAxis:[0,1,0],sewnEdges:['v0'],belly,leechRoach,battens,footRise:-.06,braceLimit:1.15};
}
// Stations forward of amidships differ; the run aft keeps the original .90 and .94.
const additionalAftEntryV=[.90,.90,.90,.90,.90,.90,.90],additionalAftFlare=[.94,.94,.94,.94,.94,.94,.94];
const additionalCrewIDs=['ines','tomas','beatriz','duarte','joao','catarina','leonor','rui','maria','afonso','isabel','pedro'];
function additionalStationsForCrew(){
  const positions=[[.60,4.4],[-.60,4.4],[-1,-3.5],[1,-3.5],[-.95,-.8],[.95,-.8],[-.9,1.2],[.9,1.2],[-.45,-4.9],[.45,-4.9],[-.72,3.2],[0,4.8]];
  return Object.fromEntries(additionalCrewIDs.map((id,i)=>{const [x,z]=positions[i];return [id,{x,z,route:i===11?[z,z]:[z,z+(i<2?.2:.45)],yaw:i===11?Math.PI:undefined}];}));
}
const pintaScale=25.908/12,santaScale=28.3/12,dhowScale=19.5/12,xebecScale=22.0/12,junkScale=24.0/12;
const ADDITIONAL_REGIONAL_STATIONS=Object.freeze([
  ['ines',-.52,3.62],['tomas',.56,5.12],['beatriz',-.82,-3.05],['duarte',.82,-3.05],
  ['joao',-.85,-.65],['catarina',.85,-.65],['leonor',-.78,1.15],['rui',.78,1.15],
  ['maria',-.36,-4.35],['afonso',.36,-4.35],['isabel',-.76,1.65],['pedro',-.14,3.88],
]);
function regionalStationsForCrew(helmZ=4.55){
  return Object.fromEntries(ADDITIONAL_REGIONAL_STATIONS.map(([id,x,z],i)=>
    [id,{x,z:id==='pedro'?helmZ:z,route:id==='pedro'?[helmZ,helmZ]:[z,z+(i<2?.18:.36)],yaw:id==='pedro'?2.74:undefined}]));
}
export const ADDITIONAL_DESIGNS=deepFreeze({
  pinta:{id:'pinta',modelCode:2,name:'Pinta',revision:1,status:'planned',family:'caravel',
    frame:{length:12,beam:3.6,verticalScale:pintaScale},runtime:{length:25.908,beam:7.0104},
    interpretation:'Enlarged Sanger replica size profile with authored historical mixed rig; not original 1492 offsets.',
    profile:additionalProfile({draft:2.286/pintaScale-.075,deck:.68,sheerFore:.34,sheerAft:.18,bowRake:1.25,sternRake:.45,stemTop:1.40,
      waterline:[0,.11,.44,.98,1.44,1.72,1.8,1.74,1.56,1.23,.86,.58,.43],
      deckWidths:[0,.20,.62,1.14,1.55,1.75,1.8,1.76,1.61,1.38,1.10,.82,.65],
      bottomWidths:[0,.02,.10,.32,.62,.82,.88,.83,.68,.44,.19,.055,0],
      entryV:[1,.68,.74,.82,.88,.90,...additionalAftEntryV],flare:[1,1.16,1.12,1.06,1,.96,...additionalAftFlare]}),
    wales:[{y:.28,half:.07},{y:.78,half:.06}],
    deckZones:[{id:'main',bounds:[-6,6],height:.68},{id:'forecastle',bounds:[-6,-4.2],height:1.0},{id:'quarter',bounds:[2.8,6],height:1.24}],
    barrier:.40,keel:{bounds:[-4.75,5.45],depth:.075,width:.07},
    helm:{x:.65,z:4.6,eyeAboveDeck:1.6},steering:{kind:'rudder',control:'direct-tiller',pivot:[0,-.20,6.02],handle:[0,1.68,4.95]},
    masts:[{id:'fore',z:-3.20,height:9.5,radius:.09,rake:.08},{id:'main',z:0,height:11.6,radius:.125,rake:.10},{id:'mizzen',z:3.7,height:9,radius:.08,rake:.12}],
    surfaces:[additionalSquare(1,'fore-course',0,7.2,-3.38,4.9,4.2,1.5,.28),
      additionalSquare(2,'main-course',1,9.7,-.22,6.0,5.2,1.5,.34),
      {id:3,name:'mizzen-lateen',mast:2,controlGroup:'mizzen',kind:'lateen',corners:[[0,8.7,5.6],[0,3.0,1.7],[0,1.8,6.2]],pivot:[0,5.9,3.68],belly:.28,yardClearance:.27,transferLift:1.0,contactClearance:.08}],
    bowsprit:{a:[0,1.45,-4.85],b:[0,2.40,-8.15],radius:.085},
    hatch:{centre:[0,.75,-1.8],size:[.85,.10,.95]},
    crewStations:{...additionalStationsForCrew(),pedro:{x:-.144,z:5.06,route:[5.06,5.06],yaw:2.74}},
    supplementalCrewStations:{
      pinta_f1:{x:-.34,z:-4.45,route:[-4.52,-4.38],role:'Bow lookout'},
      pinta_f2:{x:.34,z:-4.45,route:[-4.52,-4.38],role:'Anchor hand'},
      pinta_w1:{x:-1.28,z:-2.75,route:[-2.82,-2.68],role:'Fore sheet hand'},
      pinta_w2:{x:1.28,z:-2.75,route:[-2.82,-2.68],role:'Fore sheet hand'},
      pinta_w3:{x:-1.36,z:-2.15,route:[-2.22,-2.08],role:'Waist deckhand'},
      pinta_w4:{x:1.36,z:-2.15,route:[-2.22,-2.08],role:'Waist deckhand'},
      pinta_w5:{x:-1.42,z:-1.55,route:[-1.62,-1.48],role:'Waist deckhand'},
      pinta_w6:{x:1.42,z:-1.55,route:[-1.62,-1.48],role:'Waist deckhand'},
      pinta_w7:{x:-1.42,z:-.20,route:[-.27,-.13],role:'Main tack hand'},
      pinta_w8:{x:1.42,z:-.20,route:[-.27,-.13],role:'Main tack hand'},
      pinta_w9:{x:-1.42,z:.50,route:[.43,.57],role:'Main brace hand'},
      pinta_w10:{x:1.42,z:.50,route:[.43,.57],role:'Main brace hand'},
      pinta_w11:{x:-1.38,z:1.85,route:[1.78,1.92],role:'Aft waist hand'},
      pinta_w12:{x:1.38,z:1.85,route:[1.78,1.92],role:'Aft waist hand'},
      pinta_q1:{x:-.28,z:3.10,route:[3.03,3.17],role:'Quarterdeck gunner'},
      pinta_q2:{x:.28,z:3.10,route:[3.03,3.17],role:'Quarterdeck gunner'},
      pinta_q3:{x:-.52,z:5.10,route:[5.03,5.17],yaw:Math.PI,role:'Stern watch'},
      pinta_q4:{x:.52,z:5.10,route:[5.03,5.17],yaw:Math.PI,role:'Stern lantern hand'},
    },
    loading:{crew:30,personKg:80,waterKgPerDay:5,foodKgPerDay:1.5,casksKg:1800,sparesKg:2500,designIncludesManifest:true,gmBeamFraction:.20},
    equipment:{anchors:true,anchorScale:1.1,guns:[{side:-1,z:3.3},{side:-1,z:4.5},{side:1,z:3.3},{side:1,z:4.5}],gunProvenance:'Four small period swivel guns are an authored outfit, not a recovered Pinta inventory.'},
    references:[{subject:'modern-enlarged-replica',source:'https://www.ninapinta.org/index.html',
      dimensions:[{kind:'deck-length',value:85,unit:'ft',metres:25.908},{kind:'beam',value:23,unit:'ft',metres:7.0104},{kind:'draught',value:7.5,unit:'ft',metres:2.286}],
      tonnage:{value:101,unit:null,kind:'tonnage-unspecified'},sailArea:{value:353.032,unit:'m2',kind:'replica-reported'}}],
  },
  'santa-maria':{id:'santa-maria',modelCode:3,name:'Santa María',revision:1,status:'planned',family:'nao',
    frame:{length:12,beam:3.6,verticalScale:santaScale},runtime:{length:28.3,beam:7.96},
    interpretation:'Fundación replica reported length/beam, authored nao underwater offsets and 1.95 m draft; not recovered 1492 lines.',
    profile:additionalProfile({draft:1.95/santaScale-.09,deck:(3.49-1.95)/santaScale,sheerFore:.24,sheerAft:.20,bowRake:1.0,sternRake:.26,stemTop:1.50,
      waterline:[0,.15,.60,1.20,1.58,1.77,1.8,1.79,1.68,1.48,1.22,1.01,.86],
      deckWidths:[0,.27,.80,1.38,1.66,1.79,1.8,1.79,1.73,1.58,1.42,1.28,1.18],
      bottomWidths:[0,.03,.16,.46,.76,.96,1.03,1.00,.87,.66,.41,.18,.06],
      entryV:[1,.72,.78,.85,.89,.90,...additionalAftEntryV],flare:[1,1.14,1.10,1.05,1,.96,...additionalAftFlare]}),
    wales:[{y:.27,half:.075},{y:.74,half:.065}],
    deckZones:[{id:'main',bounds:[-6,6],height:(3.49-1.95)/santaScale},{id:'forecastle',bounds:[-6,-3.95],height:1.12},{id:'quarter',bounds:[2.10,6],height:1.36},{id:'poop',bounds:[4.65,6],height:1.91}],
    barrier:.38,keel:{bounds:[-5,5.65],depth:.09,width:.085},
    helm:{x:.66,z:3.9,eyeAboveDeck:1.6},steering:{kind:'rudder',control:'direct-tiller',pivot:[0,-.12,6.02],handle:[0,1.80,4.15]},
    masts:[{id:'fore',z:-3.7,height:8.05,radius:.09,rake:.06},{id:'main',z:-.05,height:25/santaScale,radius:.13,rake:.10},{id:'mizzen',z:4.5,height:7.85,radius:.08,rake:.11}],
    surfaces:[additionalSquare(1,'fore-course',0,6.6,-3.87,3.6,3.0,1.8,.24),
      additionalSquare(2,'main-course',1,8.0,-.29,5.1,4.4,2.3,.32),
      {id:3,name:'mizzen-lateen',mast:2,controlGroup:'mizzen',kind:'lateen',corners:[[0,7.4,5.7],[0,2.8,3.8],[0,1.9,6.1]],pivot:[0,4.5,4.5],belly:.22,yardClearance:.23,transferLift:.8,contactClearance:.07},
      additionalSquare(4,'main-topsail',1,10.4,-.22,3.4,3.8,8.6,.18),
      additionalSquare(5,'spritsail',0,1.95,-7.3,2.6,2.4,.75,.13)],
    bowsprit:{a:[0,1.56,-4.9],b:[0,2.30,-8.4],radius:.095},
    lookout:{mast:0,height:4.2,placement:'User-requested foremast lookout; not a confirmed historical placement.'},
    hatch:{centre:[0,.74,-1.7],size:[1.0,.10,1.10]},
    crewStations:{...additionalStationsForCrew(),ines:{x:-.60,z:5.1,route:[5.1,5.3]},tomas:{x:.60,z:5.1,route:[5.1,5.3]},pedro:{x:-.127,z:4.25,route:[4.25,4.25],yaw:2.74},
      // Her forecastle stairs come down further aft than the Pinta's and her quarterdeck's further forward:
      // these four keep their rounds clear of the feet of both.
      beatriz:{x:-1,z:-3.25,route:[-3.25,-2.8]},duarte:{x:1,z:-3.25,route:[-3.25,-2.8]},leonor:{x:-.9,z:1.2,route:[1.2,1.35]},rui:{x:.9,z:1.2,route:[1.2,1.35]}},
    supplementalCrewStations:{
      santa_f1:{x:-.42,z:-5.28,route:[-5.36,-5.18],yaw:2.85,role:'Bow lookout'},
      santa_f2:{x:.36,z:-5.05,route:[-5.14,-4.95],yaw:-2.55,role:'Anchor hand'},
      santa_f3:{x:-.48,z:-4.22,route:[-4.32,-4.10],yaw:1.85,role:'Forecastle hand'},
      santa_f4:{x:.44,z:-4.38,route:[-4.46,-4.26],yaw:-1.40,role:'Forecastle hand'},
      // Natural working clusters across the waist (staggered cross-deck offsets & varied task yaws, never a single-file clone line)
      santa_w1:{x:-1.34,z:-2.64,route:[-2.74,-2.52],yaw:2.35,role:'Fore sheet hand'},
      santa_w2:{x:1.28,z:-2.56,route:[-2.68,-2.42],yaw:-2.10,role:'Fore sheet hand'},
      santa_w3:{x:-.92,z:-2.22,route:[-2.34,-2.08],yaw:1.15,role:'Waist deckhand'},
      santa_w4:{x:1.40,z:-1.92,route:[-2.04,-1.80],yaw:-1.65,role:'Waist deckhand'},
      santa_w5:{x:-1.42,z:-1.56,route:[-1.68,-1.44],yaw:1.45,role:'Waist deckhand'},
      santa_w6:{x:.88,z:-1.42,route:[-1.54,-1.28],yaw:-.85,role:'Hatch hand'},
      santa_w7:{x:-.84,z:-1.04,route:[-1.16,-.92],yaw:.65,role:'Main tack hand'},
      santa_w8:{x:1.38,z:-.94,route:[-1.08,-.80],yaw:-1.25,role:'Main tack hand'},
      santa_w9:{x:-1.44,z:-.52,route:[-.64,-.38],yaw:1.85,role:'Waist rigger'},
      santa_w10:{x:.76,z:-.46,route:[-.60,-.32],yaw:2.55,role:'Mainmast bitts hand'},
      santa_w11:{x:-.96,z:.04,route:[-.10,.18],yaw:-.75,role:'Main brace hand'},
      santa_w12:{x:1.34,z:.12,route:[-.02,.26],yaw:-2.30,role:'Main brace hand'},
      santa_w13:{x:-1.38,z:.58,route:[.46,.72],yaw:1.25,role:'Waist gunner'},
      santa_w14:{x:.86,z:.66,route:[.54,.80],yaw:-.45,role:'Waist gunner'},
      santa_w15:{x:-1.34,z:1.10,route:[.98,1.22],yaw:2.15,role:'Aft waist hand'},
      santa_w16:{x:1.40,z:1.18,route:[1.06,1.30],yaw:-1.75,role:'Aft waist hand'},
      santa_w17:{x:-.78,z:1.46,route:[1.36,1.54],yaw:.42,role:'Main sheet hand'},
      santa_w18:{x:1.08,z:1.52,route:[1.42,1.60],yaw:-2.65,role:'Main sheet hand'},
      santa_w19:{x:-.38,z:-2.92,route:[-3.00,-2.82],yaw:1.65,role:'Foremast hand'},
      santa_w20:{x:.42,z:-2.78,route:[-2.88,-2.68],yaw:-1.95,role:'ForeBitts hand'},
      santa_q1:{x:-.44,z:2.48,route:[2.36,2.58],yaw:2.65,role:'Quarterdeck hand'},
      santa_q2:{x:.52,z:2.38,route:[2.28,2.50],yaw:-2.25,role:'Quarterdeck hand'},
      santa_p1:{x:-.40,z:5.36,route:[5.26,5.46],yaw:2.90,role:'Poop watch'},
      santa_p2:{x:.38,z:5.44,route:[5.34,5.52],yaw:-2.75,role:'Stern lantern hand'},
    },
    loading:{crew:40,personKg:80,waterKgPerDay:5,foodKgPerDay:1.5,casksKg:2300,sparesKg:3200,designIncludesManifest:true,gmBeamFraction:.18},
    equipment:{anchors:true,anchorScale:1.25,guns:[{side:-1,z:2.95},{side:-1,z:3.85},{side:1,z:2.95},{side:1,z:3.85}],gunProvenance:'Four small period swivel guns are an authored outfit, not a recovered Santa María inventory.'},
    references:[{subject:'modern-replica',source:'https://www.fundacionnaovictoria.org/es/la-construccion-nao-santa-maria/',
      dimensions:[{kind:'length-unspecified',value:28.3,unit:'m',metres:28.3},{kind:'maximum-beam',value:7.96,unit:'m',metres:7.96},{kind:'hull-depth-not-draft',value:3.49,unit:'m',metres:3.49}],
      tonnage:{value:200,unit:'toneladas',kind:'approximate-replica-weight-loading-unspecified'},sailArea:{value:300,unit:'m2',kind:'replica-reported'}}],
  },
  'arab-dhow':{id:'arab-dhow',modelCode:9,name:'Arab Baghlah Dhow · 1550',revision:1,status:'planned',family:'dhow',
    frame:{length:12,beam:3.6,verticalScale:dhowScale},runtime:{length:19.5,beam:5.4},
    interpretation:'Ocean-going Arabian Sea & Swahili baghlah dhow: long hollow-entry raked stem, carved transom poop, no bowsprit, twin forward-raked settee/lateen masts.',
    profile:additionalProfile({draft:1.75/dhowScale-.075,deck:.62,sheerFore:.46,sheerAft:.36,bowRake:2.25,sternRake:.70,stemTop:1.72,
      waterline:[0,.08,.34,.84,1.32,1.64,1.76,1.70,1.48,1.12,.78,.56,.48],
      deckWidths:[0,.16,.52,1.04,1.48,1.72,1.80,1.74,1.56,1.32,1.08,.88,.76],
      bottomWidths:[0,.01,.06,.22,.48,.68,.74,.68,.52,.32,.14,.04,0],
      entryV:[1,.46,.56,.68,.78,.86,...additionalAftEntryV],flare:[1,1.18,1.14,1.08,1.02,.97,...additionalAftFlare]}),
    wales:[{y:.26,half:.065},{y:.72,half:.055}],
    deckZones:[{id:'main',bounds:[-6,6],height:.62},{id:'quarter',bounds:[2.25,6],height:1.18},{id:'poop',bounds:[4.55,6],height:1.70}],
    barrier:.38,keel:{bounds:[-4.15,5.25],depth:.075,width:.07},
    helm:{x:.58,z:4.10,eyeAboveDeck:1.6},steering:{kind:'rudder',control:'direct-tiller',pivot:[0,-.14,6.02],handle:[0,1.62,4.35]},
    masts:[{id:'fore',z:-1.45,height:10.6,radius:.12,rake:-.42},{id:'main',z:2.55,height:8.2,radius:.085,rake:-.22}],
    surfaces:[
      {id:1,name:'fore-lateen',mast:0,controlGroup:'fore',kind:'lateen',corners:[[0,10.2,2.15],[0,2.45,-5.55],[0,1.55,1.85]],pivot:[0,6.2,-1.70],belly:.32,yardClearance:.28,transferLift:1.0,contactClearance:.08},
      {id:2,name:'main-lateen',mast:1,controlGroup:'main',kind:'lateen',corners:[[0,7.85,5.45],[0,2.35,.15],[0,1.75,5.55]],pivot:[0,5.0,2.40],belly:.26,yardClearance:.24,transferLift:.85,contactClearance:.07},
    ],
    bowsprit:null,
    hatch:{centre:[0,.69,-2.05],size:[.82,.10,.92]},
    crewStations:regionalStationsForCrew(3.92),
    supplementalCrewStations:{
      dhow_f1:{x:-.30,z:-4.10,route:[-4.18,-4.02],role:'Bow lookout'},
      dhow_w1:{x:-1.18,z:-2.20,route:[-2.28,-2.12],role:'Fore sheet hand'},
      dhow_w2:{x:1.18,z:-2.20,route:[-2.28,-2.12],role:'Fore sheet hand'},
      dhow_w3:{x:-1.25,z:-.20,route:[-.28,-.12],role:'Main halyard hand'},
      dhow_w4:{x:1.25,z:-.20,route:[-.28,-.12],role:'Main halyard hand'},
      dhow_q1:{x:-.34,z:3.35,route:[3.28,3.42],role:'Quarterdeck gunner'},
      dhow_q2:{x:.34,z:3.35,route:[3.28,3.42],role:'Quarterdeck gunner'},
      dhow_p1:{x:-.38,z:5.20,route:[5.12,5.28],yaw:Math.PI,role:'Stern watch'},
    },
    loading:{crew:24,personKg:78,waterKgPerDay:5,foodKgPerDay:1.5,casksKg:1500,sparesKg:1900,designIncludesManifest:true,gmBeamFraction:.20},
    equipment:{anchors:true,anchorScale:1.05,guns:[{side:-1,z:3.10},{side:-1,z:4.05},{side:1,z:3.10},{side:1,z:4.05}],gunProvenance:'Four period swivel guns mounted on the baghlah quarterdeck.'},
    references:[{subject:'historical-type',source:'Arabian Sea / Swahili baghlah dhow reconstruction',
      dimensions:[{kind:'deck-length',value:19.5,unit:'m',metres:19.5},{kind:'beam',value:5.4,unit:'m',metres:5.4},{kind:'draught',value:1.75,unit:'m',metres:1.75}],
      tonnage:{value:110,unit:'tons',kind:'approx-burthen'},sailArea:{value:245,unit:'m2',kind:'estimated'}}],
  },
  'ottoman-xebec':{id:'ottoman-xebec',modelCode:10,name:'Ottoman / Barbary Xebec · 1550',revision:1,status:'planned',family:'xebec',
    frame:{length:12,beam:3.6,verticalScale:xebecScale},runtime:{length:22.0,beam:5.2},
    interpretation:'Swift Mediterranean & Barbary xebec-fusta cruiser: narrow racing beam, projecting beakhead spar, low flush waist with sweeps, three lateen masts.',
    profile:additionalProfile({draft:1.55/xebecScale-.07,deck:.50,sheerFore:.36,sheerAft:.34,bowRake:2.20,sternRake:.88,stemTop:1.45,
      waterline:[0,.10,.44,1.00,1.46,1.72,1.79,1.72,1.51,1.18,.84,.56,.40],
      deckWidths:[0,.21,.64,1.16,1.58,1.75,1.80,1.75,1.59,1.32,1.02,.76,.60],
      bottomWidths:[0,.01,.09,.32,.60,.77,.81,.77,.60,.37,.16,.05,0],
      entryV:[1,.50,.60,.72,.82,.88,...additionalAftEntryV],flare:[1,1.18,1.14,1.08,1.02,.98,...additionalAftFlare]}),
    wales:[{y:.20,half:.055},{y:.62,half:.048}],
    deckZones:[{id:'main',bounds:[-6,6],height:.50},{id:'quarter',bounds:[3.05,6],height:.98}],
    barrier:.34,keel:{bounds:[-4.25,5.15],depth:.07,width:.065},
    helm:{x:.52,z:4.50,eyeAboveDeck:1.55},steering:{kind:'rudder',control:'direct-tiller',pivot:[0,-.16,6.02],handle:[0,1.42,4.85]},
    masts:[{id:'fore',z:-3.35,height:8.5,radius:.085,rake:-.42},{id:'main',z:-.10,height:10.5,radius:.115,rake:-.08},{id:'mizzen',z:3.65,height:7.4,radius:.075,rake:.10}],
    surfaces:[
      {id:1,name:'fore-lateen',mast:0,controlGroup:'fore',kind:'lateen',corners:[[0,8.1,-.35],[0,2.05,-6.95],[0,1.35,-.65]],pivot:[0,5.0,-3.65],belly:.26,yardClearance:.24,transferLift:.95,contactClearance:.07},
      {id:2,name:'main-lateen',mast:1,controlGroup:'main',kind:'lateen',corners:[[0,10.0,3.45],[0,2.35,-3.65],[0,1.45,3.15]],pivot:[0,6.0,-.15],belly:.30,yardClearance:.26,transferLift:1.0,contactClearance:.08},
      {id:3,name:'mizzen-lateen',mast:2,controlGroup:'mizzen',kind:'lateen',corners:[[0,7.05,5.85],[0,2.15,1.65],[0,1.45,6.05]],pivot:[0,4.6,3.70],belly:.22,yardClearance:.22,transferLift:.80,contactClearance:.07},
    ],
    bowsprit:{a:[0,1.12,-4.75],b:[0,1.95,-8.35],radius:.072},
    hatch:{centre:[0,.57,-1.75],size:[.76,.09,.88]},
    crewStations:regionalStationsForCrew(4.85),
    supplementalCrewStations:{
      xebec_f1:{x:-.28,z:-4.20,route:[-4.28,-4.12],role:'Bow lookout'},
      xebec_w1:{x:-1.06,z:-2.25,route:[-2.32,-2.18],role:'Waist sweep hand'},
      xebec_w2:{x:1.06,z:-2.25,route:[-2.32,-2.18],role:'Waist sweep hand'},
      xebec_w3:{x:-1.12,z:.45,route:[.38,.52],role:'Main sheet hand'},
      xebec_w4:{x:1.12,z:.45,route:[.38,.52],role:'Main sheet hand'},
      xebec_q1:{x:-.30,z:3.75,route:[3.68,3.82],role:'Quarterdeck gunner'},
      xebec_q2:{x:.30,z:3.75,route:[3.68,3.82],role:'Quarterdeck gunner'},
    },
    loading:{crew:28,personKg:78,waterKgPerDay:5,foodKgPerDay:1.5,casksKg:1400,sparesKg:1800,designIncludesManifest:true,gmBeamFraction:.19},
    equipment:{anchors:true,anchorScale:1.0,guns:[{side:-1,z:3.65},{side:-1,z:4.65},{side:1,z:3.65},{side:1,z:4.65}],gunProvenance:'Four period swivel guns on the xebec quarterdeck rail.'},
    references:[{subject:'historical-type',source:'16th-century Ottoman & Barbary xebec-fusta reconstruction',
      dimensions:[{kind:'deck-length',value:22.0,unit:'m',metres:22.0},{kind:'beam',value:5.2,unit:'m',metres:5.2},{kind:'draught',value:1.55,unit:'m',metres:1.55}],
      tonnage:{value:105,unit:'tons',kind:'approx-burthen'},sailArea:{value:260,unit:'m2',kind:'estimated'}}],
  },
  'asian-junk':{id:'asian-junk',modelCode:11,name:'East Asian Batten-Sail Junk · 1550',revision:1,status:'planned',family:'junk',
    frame:{length:12,beam:3.6,verticalScale:junkScale},runtime:{length:24.0,beam:7.0},
    interpretation:'Ming Fu-Chuan & Nanyang jong: wide flat-bottomed chined hull, bluff bow shoulders, high stepped poop gallery, no bowsprit, three bamboo-battened lug sails.',
    profile:additionalProfile({draft:2.10/junkScale-.08,deck:.64,sheerFore:.34,sheerAft:.52,bowRake:.68,sternRake:.42,stemTop:1.55,
      waterline:[0,.62,1.02,1.44,1.68,1.78,1.80,1.79,1.72,1.56,1.36,1.14,.94],
      deckWidths:[0,.86,1.24,1.56,1.74,1.79,1.80,1.79,1.74,1.62,1.48,1.32,1.16],
      bottomWidths:[0,.44,.82,1.14,1.34,1.44,1.46,1.44,1.34,1.18,.98,.78,.56],
      entryV:[1,.88,.90,.92,.94,.95,...additionalAftEntryV],flare:[1,1.12,1.09,1.05,1.02,.98,...additionalAftFlare]}),
    wales:[{y:.26,half:.07},{y:.72,half:.06}],
    deckZones:[{id:'main',bounds:[-6,6],height:.64},{id:'quarter',bounds:[2.05,6],height:1.22},{id:'poop',bounds:[4.25,6],height:1.86}],
    barrier:.38,keel:{bounds:[-4.95,5.45],depth:.08,width:.085},
    helm:{x:.62,z:3.85,eyeAboveDeck:1.6},steering:{kind:'rudder',control:'direct-tiller',pivot:[0,-.12,6.02],handle:[0,1.78,4.15]},
    masts:[{id:'fore',z:-3.55,height:8.4,radius:.095,rake:-.12},{id:'main',z:-.05,height:11.2,radius:.135,rake:.04},{id:'mizzen',z:3.65,height:7.8,radius:.085,rake:.08}],
    surfaces:[
      additionalJunkLug(1,'fore-lug',0,-3.55,{zFore:-4.62,zAft:-1.58,throatY:5.75,peakY:7.95,footForeY:1.95,footAftY:2.10,xOff:.14,belly:.56,leechRoach:.56,battens:5}),
      additionalJunkLug(2,'main-lug',1,-.05,{zFore:-1.12,zAft:2.28,throatY:7.55,peakY:10.65,footForeY:2.15,footAftY:2.35,xOff:.17,belly:.70,leechRoach:.72,battens:6}),
      additionalJunkLug(3,'mizzen-lug',2,3.65,{zFore:2.86,zAft:5.36,throatY:5.45,peakY:7.45,footForeY:2.45,footAftY:2.58,xOff:.13,belly:.48,leechRoach:.48,battens:4}),
    ],
    bowsprit:null,
    hatch:{centre:[0,.69,-1.75],size:[.96,.10,1.05]},
    crewStations:regionalStationsForCrew(3.96),
    supplementalCrewStations:{
      junk_f1:{x:-.42,z:-4.85,route:[-4.92,-4.78],role:'Bow lookout'},
      junk_f2:{x:.42,z:-4.85,route:[-4.92,-4.78],role:'Anchor hand'},
      junk_w1:{x:-1.36,z:-2.25,route:[-2.32,-2.18],role:'Fore batten sheet hand'},
      junk_w2:{x:1.36,z:-2.25,route:[-2.32,-2.18],role:'Fore batten sheet hand'},
      junk_w3:{x:-1.42,z:.45,route:[.38,.52],role:'Main halyard hand'},
      junk_w4:{x:1.42,z:.45,route:[.38,.52],role:'Main halyard hand'},
      junk_q1:{x:-.34,z:2.95,route:[2.88,3.02],role:'Quarterdeck gunner'},
      junk_q2:{x:.34,z:2.95,route:[2.88,3.02],role:'Quarterdeck gunner'},
      junk_p1:{x:-.42,z:5.15,route:[5.08,5.22],yaw:Math.PI,role:'Stern gallery watch'},
    },
    loading:{crew:34,personKg:76,waterKgPerDay:5,foodKgPerDay:1.5,casksKg:2100,sparesKg:2800,designIncludesManifest:true,gmBeamFraction:.21},
    equipment:{anchors:true,anchorScale:1.15,guns:[{side:-1,z:2.85},{side:-1,z:3.75},{side:1,z:2.85},{side:1,z:3.75}],gunProvenance:'Four period swivel guns mounted on the junk quarterdeck.'},
    references:[{subject:'historical-type',source:'16th-century Ming Fu-Chuan & Malay jong reconstruction',
      dimensions:[{kind:'deck-length',value:24.0,unit:'m',metres:24.0},{kind:'beam',value:7.0,unit:'m',metres:7.0},{kind:'draught',value:2.10,unit:'m',metres:2.10}],
      tonnage:{value:190,unit:'tons',kind:'approx-burthen'},sailArea:{value:310,unit:'m2',kind:'estimated'}}],
  },
});

export function additionalDesign(id){const design=ADDITIONAL_DESIGNS[id];if(!design)throw Error('No additional vessel design: '+id);return design;}
export function additionalHullWidth(id,z,y){return hullLoftWidth(additionalDesign(id).profile,z,y);}
export function additionalHullDeck(id,z){return hullLoftDeck(additionalDesign(id).profile,z);}
export function additionalDeck(id,z){
  const d=additionalDesign(id);let y=d.profile.deck;
  for(const zone of d.deckZones)if(z>=zone.bounds[0]&&z<=zone.bounds[1])y=Math.max(y,zone.height);
  return y+hullLoftSheer(d.profile,z);
}
export function additionalDeckWidth(id,z){return Math.max(0,additionalHullWidth(id,z,additionalDeck(id,z))-.045);}
// Shared visible flights and crew routes, ordered bow to stern. Heights include
// sheer; callers interpolate between these endpoints, rather than stepping
// instantly onto the next raised platform.
export function additionalStairFlights(id){
  const d=additionalDesign(id),boundaries=[...new Set(d.deckZones.flatMap(zone=>zone.bounds))].filter(z=>z>-6&&z<6).sort((a,b)=>a-b);
  const level=z=>d.deckZones.reduce((y,zone)=>z>=zone.bounds[0]&&z<=zone.bounds[1]?Math.max(y,zone.height):y,d.profile.deck),flights=[];
  for(const boundary of boundaries){
    const before=level(boundary-.001),after=level(boundary+.001);if(Math.abs(before-after)<.001)continue;
    const rising=after>before,z0=boundary-(rising?.55:.05),z1=boundary+(rising?.05:.55);
    const zoneId=d.deckZones.find(zone=>zone.height===Math.max(before,after)&&boundary>=zone.bounds[0]&&boundary<=zone.bounds[1])?.id??'main';
    for(const side of [-1,1])flights.push({id:zoneId+'.stairs.'+(side<0?'port':'starboard'),zoneId,side,x:side*.72,width:.38,z0,z1,
      y0:before+hullLoftSheer(d.profile,z0),y1:after+hullLoftSheer(d.profile,z1)});
  }
  return flights;
}
