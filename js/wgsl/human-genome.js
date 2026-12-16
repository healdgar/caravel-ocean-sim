// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// GPU WGSL 48-Locus Diploid Human Genome Evaluator, Phenotype Packer, and FACS Facial Musculature Engine.
// Executes inside crewContinuumStand (@compute, 1 workgroup per visible human) and writes 16 vec4f (256 B) of
// evaluated biometrics + pigmentation + hair/beard genetics + live facial muscle activations into the tail of each
// person's skinnedPoses slice (zero extra storage buffers in vertex/fragment shaders; AGENTS.md rules 1-3).
// Bit-exact math parity with forestmodeler/gardenplans/human_genome.py and js/human-genome.js.
import {
  HUMAN_GENOME_WORDS,
  HUMAN_PHENOTYPE_VEC4S,
  LOCUS_MODE,
  REF_ADULT_HEIGHT_FEMALE_M,
  REF_ADULT_HEIGHT_MALE_M,
} from '../human-genome.js';

export const HUMAN_GENOME_PHENO_BIT = 1 << 18; // ContinuumRecord.spare.w bit 18: 16-vec4f phenotype tail present in continuumPoses
export { HUMAN_GENOME_WORDS, HUMAN_PHENOTYPE_VEC4S };

export const HUMAN_GENOME_WGSL = /* wgsl */`
const HUMAN_PHENOTYPE_VEC4S:u32=${HUMAN_PHENOTYPE_VEC4S}u;
const HUMAN_GENOME_PHENO_BIT:u32=${HUMAN_GENOME_PHENO_BIT >>> 0}u;

struct HumanGenomePacked {
  a0:vec4u,   // loci 0..15  (4 diploid loci per u32: low nibble=maternal, high nibble=paternal)
  a1:vec4u,   // loci 16..31
  a2:vec4u,   // loci 32..47
  hdr:vec4u,  // x=sexXY|(schemaVer<<1)|(gen<<8)|(salt<<16), y=personId, z=motherId, w=fatherId
};

fn hgClamp(v:f32,lo:f32,hi:f32)->f32 { return clamp(v,lo,hi); }
fn hgSmooth(a:f32,b:f32,x:f32)->f32 {
  let t=clamp((x-a)/max(b-a,1e-6),0.0,1.0);
  return t*t*(3.0-2.0*t);
}
fn hgHash(v:u32)->u32 {
  var h=v*0x9e3779b1u+0x85ebca6bu;
  h=(h^(h>>15u))*0x2c1b3c6du;
  return h^(h>>13u);
}
fn hgU01(seed:u32,ch:u32)->f32 {
  return f32(hgHash(seed*131u+ch*0x27d4eb2du+29u)&0xffffffu)*(1.0/16777216.0);
}
fn hgBellAllele(seed:u32,ch:u32,mean:f32,sd:f32)->u32 {
  // Irwin-Hall approximate Gaussian (sum of 3 uniforms -> sd ~0.50 -> scale by 2.0*sd)
  let s=(hgU01(seed,ch*3u)+hgU01(seed,ch*3u+1u)+hgU01(seed,ch*3u+2u)-1.5)*2.0;
  return u32(clamp(round(mean+s*sd),0.0,15.0));
}

fn hgPackPair(m:u32,p:u32)->u32 { return (m&15u)|((p&15u)<<4u); }

fn hgLocusByte(g:HumanGenomePacked,idx:u32)->u32 {
  let wIdx=idx>>2u;
  let shift=(idx&3u)*8u;
  var w=0u;
  if(wIdx<4u){w=g.a0[wIdx];}
  else if(wIdx<8u){w=g.a1[wIdx-4u];}
  else{w=g.a2[wIdx-8u];}
  return (w>>shift)&255u;
}

fn hgExpressLocus(g:HumanGenomePacked,idx:u32,mode:u32,xy:bool)->f32 {
  let b=hgLocusByte(g,idx);
  let m=f32(b&15u)*(1.0/15.0);
  let p=f32((b>>4u)&15u)*(1.0/15.0);
  if(mode==${LOCUS_MODE.ADDITIVE}u){return 0.5*(m+p);}
  if(mode==${LOCUS_MODE.PARTIAL_DOMINANT}u){return 0.65*max(m,p)+0.35*min(m,p);}
  if(mode==${LOCUS_MODE.DOMINANT_HIGH}u){return 0.85*max(m,p)+0.15*min(m,p);}
  if(mode==${LOCUS_MODE.RECESSIVE_HIGH}u){return 0.80*min(m,p)+0.10*(m+p);}
  if(mode==${LOCUS_MODE.X_LINKED}u){return select(0.5*(m+p),m,xy);}
  if(mode==${LOCUS_MODE.Y_LINKED}u){return select(0.0,p,xy);}
  return 0.5*(m+p);
}

// Synthesize a coherent 48-locus diploid genome on GPU when no explicit board pedigree genome was uploaded
// (e.g., ship deckhands, trade vessel crews, coastal garrisons). Infers pigmentation/curl priors smoothly from the
// actor's linear skin/hair look without branching on ancestry strings, so every human runs the exact same pipeline.
fn humanGenomeSynthesize(identity:u32,female:bool,skinRgb:vec3f,hairRgb:vec3f,indigenous:bool)->HumanGenomePacked {
  let xy=!female;
  // Invert Beer-Lambert skin luma smoothly into epidermal eumelanin prior [2.5..13.8]
  let skinLuma=clamp(dot(skinRgb,vec3f(0.299,0.587,0.114)),0.010,0.40);
  let tauEst=clamp(-log(skinLuma/0.32)/1.08,0.20,2.85);
  let eumelPrior=clamp(pow(max((tauEst-0.20)/2.65,0.0),1.0/1.38)*15.0,2.2,14.2);
  let hairLuma=clamp(dot(hairRgb,vec3f(0.299,0.587,0.114)),0.004,0.45);
  let hairEuPrior=clamp(pow(max((-log(hairLuma/0.54)/1.12-0.55)/4.40,0.0),1.0/1.35)*15.0,3.0,14.5);
  let redTint=clamp((hairRgb.r-hairRgb.g*2.1)*3.6,0.0,1.0);
  let hairRedPrior=clamp(2.2+redTint*11.5,1.0,14.2);
  // Smooth continuous curl & facial-feature allele correlation (no discrete labels!)
  let deepMel=hgSmooth(8.5,13.0,eumelPrior);
  let curlPrior=select(mix(4.2,13.4,deepMel),1.6,indigenous);
  let alaePrior=select(mix(6.0,11.2,deepMel),8.4,indigenous);
  let lipPrior=select(mix(6.4,11.2,deepMel),8.5,indigenous);
  let irisPrior=select(mix(8.5,13.8,hgSmooth(4.0,10.5,eumelPrior)),13.6,indigenous);
  let beardPrior=select(mix(9.4,7.6,deepMel),3.0,indigenous);
  let zygPrior=select(mix(7.4,9.0,deepMel),10.8,indigenous);
  let epiPrior=select(3.2,9.2,indigenous);

  var bytes:array<u32,48>;
  for(var k=0u;k<48u;k++){
    var mu=7.5;var sd=2.2;
    if(k==1u){mu=mix(7.4,9.2,deepMel);}
    else if(k==2u||k==3u){mu=mix(7.5,8.9,deepMel);}
    else if(k==20u){mu=epiPrior;sd=1.9;}
    else if(k==21u){mu=select(mix(9.2,5.3,deepMel),8.1,indigenous);}
    else if(k==24u){mu=alaePrior;}
    else if(k==25u){mu=zygPrior;}
    else if(k==26u){mu=select(mix(6.2,9.6,deepMel),8.0,indigenous);}
    else if(k==29u){mu=lipPrior;}
    else if(k==32u||k==33u){mu=eumelPrior;sd=1.1;}
    else if(k==34u){mu=select(7.8,10.2,indigenous);}
    else if(k==35u){mu=irisPrior;sd=2.8;}
    else if(k==37u){mu=hairEuPrior;sd=1.3;}
    else if(k==38u){mu=hairRedPrior;sd=2.2;}
    else if(k==39u){mu=curlPrior;sd=1.8;}
    else if(k==40u){mu=select(8.0,12.2,indigenous);sd=1.8;}
    else if(k==42u){mu=select(8.9,5.2,indigenous);sd=2.2;}
    else if(k==43u){mu=beardPrior;sd=2.3;}
    else if(k==44u){mu=select(mix(7.6,5.8,deepMel),3.0,indigenous);sd=2.4;}
    let m=hgBellAllele(identity,k*2u+1u,mu,sd);
    let p=hgBellAllele(identity,k*2u+2u,mu,sd);
    if(k>=46u){bytes[k]=select(0u,hgPackPair(0u,p),xy);}
    else if(k>=42u&&xy){bytes[k]=hgPackPair(m,0u);}
    else{bytes[k]=hgPackPair(m,p);}
  }
  var a0=vec4u(0u);var a1=vec4u(0u);var a2=vec4u(0u);
  for(var w=0u;w<4u;w++){
    a0[w]=bytes[w*4u]|(bytes[w*4u+1u]<<8u)|(bytes[w*4u+2u]<<16u)|(bytes[w*4u+3u]<<24u);
    a1[w]=bytes[16u+w*4u]|(bytes[17u+w*4u]<<8u)|(bytes[18u+w*4u]<<16u)|(bytes[19u+w*4u]<<24u);
    a2[w]=bytes[32u+w*4u]|(bytes[33u+w*4u]<<8u)|(bytes[34u+w*4u]<<16u)|(bytes[35u+w*4u]<<24u);
  }
  let hdr=select(0u,1u,xy)|(1u<<1u)|((hgHash(identity)&0xffffu)<<16u);
  return HumanGenomePacked(a0,a1,a2,vec4u(hdr,identity,0u,0u));
}

// Evaluate a 48-locus diploid HumanGenomePacked + developmental state + live facial expression into 16 vec4f.
fn humanEvalPhenotype(
  g:HumanGenomePacked,
  ageYears:f32,
  nutrition:f32,
  activity:f32,
  vis:vec4f,
  expr:vec4f,
  eyeF:vec4f,
  battleGrit:f32
)->array<vec4f,16> {
  let age=hgClamp(ageYears,1.0,95.0);
  let nutr=hgClamp(nutrition,0.70,1.15);
  let act=hgClamp(activity,0.0,1.0);
  let xy=(g.hdr.x&1u)!=0u;

  var u:array<f32,48>;
  var z:array<f32,48>;
  for(var k=0u;k<48u;k++){
    var mode=${LOCUS_MODE.ADDITIVE}u;
    if(k==10u||k==20u||k==21u||k==32u||k==37u){mode=${LOCUS_MODE.PARTIAL_DOMINANT}u;}
    else if(k==35u){mode=${LOCUS_MODE.DOMINANT_HIGH}u;}
    else if(k==38u){mode=${LOCUS_MODE.RECESSIVE_HIGH}u;}
    else if(k>=42u&&k<=45u){mode=${LOCUS_MODE.X_LINKED}u;}
    else if(k>=46u){mode=${LOCUS_MODE.Y_LINKED}u;}
    let v=hgExpressLocus(g,k,mode,xy);
    u[k]=v;
    z[k]=2.0*v-1.0;
  }

  let childness=hgClamp((15.5-age)/10.5,0.0,1.0);
  let puberty=hgSmooth(11.5,19.0,age);
  let elderness=hgSmooth(50.0,78.0,age);

  let arSens=u[42];
  let yVir=select(0.0,u[46],xy);
  let yShox=select(0.0,u[47],xy);
  let vir=puberty*select(0.08*arSens,(0.55+0.45*yVir)*(0.60+0.40*arSens),xy);

  var ageHeightFrac=1.0-0.032*elderness;
  if(age<12.5){
    let t=hgClamp((age-1.0)/11.5,0.0,1.0);
    ageHeightFrac=0.44+0.41*pow(max(t,1e-5),0.78);
  }else if(age<19.0){
    let t=hgClamp((age-12.5)/6.5,0.0,1.0);
    ageHeightFrac=0.85+0.15*(1.0-(1.0-t)*(1.0-t));
  }

  let adultBase=1.60+select(0.0,0.075,xy)+0.045*yShox;
  let adultGenetic=adultBase*(1.0+0.078*z[0]+0.018*z[1])*(0.90+0.10*nutr);
  let statureM=hgClamp(adultGenetic*ageHeightFrac,0.72,2.08);
  let statureScale=statureM/select(${REF_ADULT_HEIGHT_FEMALE_M.toFixed(4)},${REF_ADULT_HEIGHT_MALE_M.toFixed(4)},xy);

  let limbRatio=tanh(0.85*z[1]-0.35*childness);
  let brachialIdx=tanh(0.85*z[2]);
  let cruralIdx=tanh(0.85*z[3]);
  let claviculaW=tanh(0.85*z[4]+0.24*vir-0.30*childness);
  let thoracicD=tanh(0.85*z[5]+0.16*vir+0.12*z[7]);
  let pelvisW=tanh(0.85*z[6]+select(0.28*puberty,0.0,xy)-0.22*childness);
  let robusticity=tanh(0.85*z[7]+0.14*vir);
  let cervicalLen=tanh(0.85*z[8]-0.12*elderness);
  let acralScale=tanh(0.85*z[9]+0.10*z[7]);

  let muscleMass=tanh(0.85*z[10]+0.35*(act-0.5)+0.22*vir-0.25*elderness-0.35*childness);
  let adiposity=tanh(0.85*z[11]+0.55*(nutr-1.0)+0.22*elderness-0.20*(act-0.5)-0.30*childness);
  let gynoidAndroid=tanh(0.85*z[12]+select(-0.32,0.28,xy)*puberty+0.18*elderness);
  let buccalFat=tanh(0.85*z[13]+0.35*adiposity+0.22*childness-0.28*elderness);

  // 17 craniofacial biometric traits with global L2 anthropometric covariance cap
  let adultF=1.0-0.55*childness;
  var rf:array<f32,17>;
  rf[0]=z[14];rf[1]=z[15];rf[2]=z[16];rf[3]=z[17]+0.32*vir;
  rf[4]=z[18];rf[5]=z[19];rf[6]=z[20];rf[7]=z[21];rf[8]=z[22];
  rf[9]=z[23];rf[10]=z[24];rf[11]=z[25];rf[12]=z[26];
  rf[13]=z[27]+0.28*vir;rf[14]=z[28]+0.20*vir;rf[15]=z[29];rf[16]=z[30];
  var fSq=1e-6;
  for(var i=0u;i<17u;i++){fSq+=rf[i]*rf[i];}
  let fCap=min(1.0,2.85/sqrt(fSq))*adultF;
  var cf:array<f32,17>;
  for(var i=0u;i<17u;i++){cf[i]=tanh(0.95*rf[i]*fCap);}
  let muscleTone=hgClamp(0.65+0.35*u[31],0.55,1.15);

  // Beer-Lambert continuous epidermal eumelanin + pheomelanin linear-sRGB skin optics (physical PBR reflectance)
  let eumel=hgClamp(0.54*u[32]+0.46*u[33],0.0,1.0);
  let pheo=u[34];
  let tau=0.20+2.65*pow(max(eumel,1e-5),1.38);
  let skinR=hgClamp((0.46+0.05*(pheo-0.5))*exp(-0.88*tau),0.018,0.44);
  let skinG=hgClamp((0.28+0.03*(pheo-0.5)-0.025*(1.0-eumel)*max(0.0,pheo-0.5))*exp(-1.14*tau),0.008,0.28);
  let skinB=hgClamp((0.20-0.045*(pheo-0.5))*exp(-1.38*tau),0.005,0.20);
  let skinFreckle=hgClamp((1.0-eumel)*max(0.0,u[34]-0.45)*1.45*(0.55+0.45*u[38]),0.0,1.0);

  // Genomic iris pigmentation (HERC2/OCA2 + stromal Rayleigh blue + TYRP1 lipochrome collarette)
  let irisMel=u[35];
  let irisLip=u[36];
  let irisRay=hgClamp(1.0-hgSmooth(0.18,0.72,irisMel),0.0,1.0);
  let tMid=hgSmooth(0.30,0.82,irisMel);
  let darkIn=vec3f(0.042,0.018,0.007);let darkMid=vec3f(0.016,0.007,0.003);
  let hazelIn=vec3f(0.088,0.056,0.018);let hazelMid=vec3f(0.032,0.040,0.024);
  let blueIn=vec3f(0.046+0.048*irisLip,0.068+0.032*irisLip,0.095-0.035*irisLip);
  let blueMid=vec3f(0.018+0.020*irisLip,0.044+0.024*irisLip,0.078-0.030*irisLip);
  let irisIn=clamp(mix(mix(hazelIn,blueIn,irisRay),darkIn,tMid),vec3f(0.005),vec3f(0.22));
  let irisMid=clamp(mix(mix(hazelMid,blueMid,irisRay),darkMid,tMid),vec3f(0.003),vec3f(0.16));
  let irisLimbal=hgClamp(0.55+0.35*irisLip+0.10*(1.0-elderness),0.35,1.0);

  // Hair pigment (KITLG eumelanin + true recessive MC1R copper/auburn) + IRF4 graying
  let hEu=u[37];let hRed=u[38];
  let hTau=0.55+4.40*pow(max(hEu,1e-5),1.35);
  let mc1r=hgSmooth(0.56,0.92,hRed)*(1.0-0.85*hgSmooth(0.45,0.82,hEu));
  let hairCol=vec3f(
    hgClamp(exp(-0.92*hTau)*0.68*(1.0-mc1r)+0.26*mc1r,0.004,0.58),
    hgClamp(exp(-1.18*hTau)*0.52*(1.0-mc1r)+0.052*mc1r,0.0035,0.42),
    hgClamp(exp(-1.55*hTau)*0.26*(1.0-mc1r)+0.011*mc1r,0.003,0.22)
  );
  let grayOnset=32.0+36.0*u[41];
  let grayFrac=hgSmooth(grayOnset,grayOnset+26.0,age);

  let hairCurl=u[39];
  let hairCaliber=u[40];
  let browFull=hgClamp(0.32+0.48*u[40]+0.20*vir,0.20,1.0);
  let hairlineRec=hgClamp(u[44]*hgSmooth(24.0,62.0,age)*(0.85*vir+0.15*select(0.05,1.0,xy)),0.0,1.0);

  // Androgen-modulated facial hair zones
  let beardAge=hgSmooth(16.0,29.0,age);
  let andDrive=select(0.0,arSens*(0.45+0.55*yVir)*beardAge,xy);
  let patV=u[43];
  let bMust=hgClamp(andDrive*(0.45+0.70*patV),0.0,1.0);
  let bChin=hgClamp(andDrive*(0.38+0.78*patV),0.0,1.0);
  let bJaw=hgClamp(andDrive*max(0.0,patV-0.18)*1.25,0.0,1.0);
  let wrinkle=hgClamp(hgSmooth(32.0,80.0,age)*(1.20-0.45*u[45]),0.0,1.0);

  // Live FACS anatomical facial musculature activations driven by speech visemes + expression + gaze + grit
  let auFrontalis=hgClamp(expr.z,0.0,1.0)*muscleTone;
  let auCorrugator=hgClamp(expr.w,0.0,1.0)*muscleTone;
  let auOrbOculi=hgClamp(eyeF.y+expr.x*0.52+expr.w*0.25,0.0,1.0)*muscleTone;
  let auLevatorLabii=hgClamp(expr.x*0.30+expr.w*0.35+vis.z*0.25,0.0,1.0)*muscleTone;
  let auZygomaticus=hgClamp(expr.x*(1.0-0.30*vis.x),0.0,1.0)*muscleTone;
  let auOrbOrisPuck=hgClamp(vis.y*(1.0-0.35*vis.x)+vis.w*0.45,0.0,1.0)*muscleTone;
  let auDepressor=hgClamp(expr.y*(1.0-0.30*vis.x),0.0,1.0)*muscleTone;
  let auMasseterMent=hgClamp(max(battleGrit*0.70+expr.w*0.45,vis.w*0.55+expr.y*0.35),0.0,1.0)*muscleTone;

  var out:array<vec4f,16>;
  out[0]=vec4f(statureScale,limbRatio,brachialIdx,cruralIdx);
  out[1]=vec4f(claviculaW,thoracicD,pelvisW,robusticity);
  out[2]=vec4f(cervicalLen,acralScale,muscleMass,adiposity);
  out[3]=vec4f(gynoidAndroid,buccalFat,cf[0],cf[1]);
  out[4]=vec4f(cf[2],cf[3],cf[4],cf[5]);
  out[5]=vec4f(cf[6],cf[7],cf[8],cf[9]);
  out[6]=vec4f(cf[10],cf[11],cf[12],cf[13]);
  out[7]=vec4f(cf[14],cf[15],cf[16],muscleTone);
  out[8]=vec4f(skinR,skinG,skinB,skinFreckle);
  out[9]=vec4f(irisIn,irisLimbal);
  out[10]=vec4f(irisMid,irisRay);
  out[11]=vec4f(hairCol,grayFrac);
  out[12]=vec4f(hairCurl,hairCaliber,browFull,hairlineRec);
  out[13]=vec4f(bMust,bChin,bJaw,wrinkle);
  out[14]=vec4f(auFrontalis,auCorrugator,auOrbOculi,auLevatorLabii);
  out[15]=vec4f(auZygomaticus,auOrbOrisPuck,auDepressor,auMasseterMent);
  return out;
}

// Compute approximate rest-pivot osteological delta for joint j (analytical mirror of Layer-1 humanOsteologyMorphPoint;
// live crewContinuumStand & humanSkeleton206Stand evaluate humanOsteologyMorphPoint directly on every joint pivot!).
fn humanJointPivotDelta(j:u32,female:bool,childness:f32,p0:vec4f,p1:vec4f,p2:vec4f,p3:vec4f,p4:vec4f)->vec3f {
  let cCurve=select(0.0,pow(childness,0.84),childness>0.001);
  let cF=1.0-0.68*cCurve;
  // Bilateral clavicle & arm chain: follow biacromial shoulder span & brachial arm length
  let isArmL=(j>=23u&&j<=49u);
  let isArmR=(j>=50u&&j<=76u);
  if(isArmL||isArmR){
    let sgn=select(-1.0,1.0,isArmL);
    let shShift=sgn*(p1.x*0.030*cF-0.020*cCurve);
    let isLower=(j>=27u&&j<=49u)||(j>=54u&&j<=76u);
    let isHand=(j>=30u&&j<=49u)||(j>=57u&&j<=76u);
    let armShift=sgn*(select(0.0,p0.y*0.015+p0.z*0.012,isLower)+select(0.0,p0.z*0.012,isHand))*cF;
    return vec3f(shShift+armShift,p0.y*0.018*cF,0.0);
  }
  // Bilateral leg chain: follow pelvis hip-socket width & crural knee/ankle height
  let isLegL=(j>=77u&&j<=84u);
  let isLegR=(j>=85u&&j<=92u);
  if(isLegL||isLegR){
    let sgn=select(-1.0,1.0,isLegL);
    let hipShift=sgn*(p1.z*0.020*cF-0.011*cCurve);
    let isKnee=(j==80u||j==88u);
    let kneeDy=select(0.0,(p0.y*0.018+p0.w*0.015)*cF,isKnee);
    return vec3f(hipShift,kneeDy,0.0);
  }
  // Cervical neck & cranium: follow cervical length & facial height
  if(j==7u||j==8u){
    return vec3f(0.0,p2.x*0.009*cF,0.0);
  }
  if(j==9u||(j>=10u&&j<=22u)){
    var d=vec3f(0.0,p2.x*0.014*cF,0.0);
    // Ocular & lid joints translate laterally by interocular_spacing while keeping fixed 24 mm oculus globe!
    if(j==15u||j==17u||j==18u||j==21u){d.x+=p4.z*0.0054*cF;}
    if(j==16u||j==19u||j==20u||j==22u){d.x-=p4.z*0.0054*cF;}
    return d;
  }
  return vec3f(0.0);
}
`;
