// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Canonical 206-Bone Human Osteology Manifest & Biomechanical Rig Specification (Terminologia Anatomica + BodyParts3D v4.0 FMA IDs).
// Single source of truth shared across offline BodyParts3D v4.0 extraction (scripts/build-human-skeleton-206.py),
// One Continuum baking (scripts/prepare-skeleton-continuum.mjs), GPU biomechanical solving (js/wgsl/human-skeleton-206.js),
// and automated verification tests.
//
// Anatomical accounting (exact classical 206 adult human bones):
//   - 202 articulated macroscopic GPU bone joints (slots 0..201, fits natively in u8x4 skin streams 0..255!)
//     * 4 pelvic/caudal (sacrum, coccyx, os_coxae_l, os_coxae_r)
//     * 24 individual articulated vertebrae (L5..L1, T12..T1, C7..C3, axis_C2, atlas_C1)
//     * 23 skull, viscerocranium & hyoid (8 neurocranium + 13 upper face + TMJ mandibula + os_hyoideum)
//     * 27 thoracic cage (manubrium_sterni, corpus_sterni, processus_xiphoideus + 24 individual ribs Costae I-XII L/R)
//     * 64 upper limbs (2 clavicles, 2 scapulae, 2 humeri, 2 ulnae, 2 radii, 16 carpals, 10 metacarpals, 28 finger phalanges)
//     * 60 lower limbs (2 femora, 2 patellae, 2 tibiae, 2 fibulae, 14 tarsals, 10 metatarsals, 28 toe phalanges)
//   - Plus 6 middle-ear auditory ossicles (malleus, incus, stapes L/R) hosted inside os_temporale_l/r
//   - Accounting for the sternum's 3 articulated segments (manubrium + corpus + xiphoid = 1 classical fused sternum):
//     202 - 2 + 6 = 206 exact adult human bones.
import { CREW_SLOT } from './crew-skeleton.js';

export const HUMAN_SKELETON_CLASSICAL_BONES = 206;
export const HUMAN_MACROSCOPIC_BONE_COUNT = 202;
export const HUMAN_PERMANENT_TEETH_COUNT = 28; // 14 upper maxillary + 14 lower mandibular BodyParts3D v4.0 permanent teeth (I1, I2, C, P1, P2, M1, M2 x 4 quadrants)

// Biomechanical solver joint classes executed on the GPU in js/wgsl/human-skeleton-206.js:
export const BONE_MOTION_CLASS = Object.freeze({
  PELVIS: 0,           // Root pelvic girdle + sacrum/coccyx
  VERTEBRA_LUMBAR: 1,  // L5..L1 sagittal flexion/extension + gentle lateral bend
  VERTEBRA_THORACIC: 2,// T12..T1 axial walk counter-rotation + thoracic kyphosis/breathing extension
  VERTEBRA_CERVICAL: 3,// C7..C3 smooth neck curve, C2 axial yaw, C1 atlanto-occipital nod
  CRANIUM: 4,          // Neurocranium + upper facial skull plates riding C1/head
  MANDIBLE: 5,         // TMJ-hinged lower jaw driven by live speech visemes & expression
  HYOID: 6,            // Floating hyoid tracking C4 & jaw/swallow
  STERNUM: 7,          // Manubrium, sternal body & xiphoid (pump-handle breathing lift)
  RIB: 8,              // Costae I-XII L/R (costovertebral pump-handle, bucket-handle & caliper breathing)
  CLAVICLE: 9,         // Sternoclavicular elevation & protraction coupled to arm elevation
  SCAPULA: 10,         // Scapulothoracic gliding & 2:1 upward rotation over posterior ribcage
  HUMERUS: 11,         // Glenohumeral ball-and-socket upper arm
  ULNA: 12,            // Humeroulnar elbow hinge (no axial twist)
  RADIUS: 13,          // Pronating/supinating radius crossing physically over ulna
  CARPAL_PROX: 14,     // Proximal wrist row (50% radiocarpal flexion/deviation)
  CARPAL_DIST: 15,     // Distal wrist row (remaining 50% midcarpal articulation)
  METACARPAL: 16,      // Palm arch + 4th/5th CMC cupping on grasp
  FINGER_PHALANX: 17,  // Proximal/middle/distal finger & thumb phalanges (tenodesis + grasp cascade)
  FEMUR: 18,           // Acetabular hip ball-and-socket thigh bone
  PATELLA: 19,         // Sesamoid kneecap gliding along femoral trochlear groove on knee flexion
  TIBIA: 20,           // Tibiofemoral knee hinge shinbone
  FIBULA: 21,          // Lateral lower-leg fibula coupled to tibia + ankle mortise
  TARSAL_ANKLE: 22,    // Talus (ankle dorsiflexion/plantarflexion)
  TARSAL_SUBTALAR: 23, // Calcaneus, navicular, cuboid, cuneiforms (subtalar pronation & arch spring)
  METATARSAL: 24,      // Forefoot rays flexing smoothly across mid-stance -> toe-off
  TOE_PHALANX: 25,     // 14 individual toe phalanges per foot flexing on push-off & balance
  TOOTH_UPPER: 26,     // 14 individual permanent maxillary teeth seated in maxilla_l/r (enamel PBR + age/1550s dentition)
  TOOTH_LOWER: 27,     // 14 individual permanent mandibular teeth seated in mandibula (moves with live TMJ jaw)
});

// Anatomical continuum pieces (20 pieces: cleanly supports per-limb battle severing & crisp hierarchical cluster cuts).
export const HUMAN_SKELETON_PIECES = Object.freeze([
  'pelvis',         // 0
  'spine_lumbar',   // 1
  'spine_thoracic', // 2
  'thorax_cage',    // 3
  'spine_cervical', // 4
  'skull_cranium',  // 5
  'skull_mandible', // 6
  'pectoral_l',     // 7
  'upperarm_l',     // 8
  'forearm_l',      // 9
  'hand_l',         // 10
  'pectoral_r',     // 11
  'upperarm_r',     // 12
  'forearm_r',      // 13
  'hand_r',         // 14
  'thigh_l',        // 15
  'shin_l',         // 16
  'foot_l',         // 17
  'thigh_r',        // 18
  'shin_r',         // 19
  'foot_r',         // 20
]);

const PIECE_IDX = Object.fromEntries(HUMAN_SKELETON_PIECES.map((n, i) => [n, i]));

const BONES = [];
const BY_ID = new Map();

function addBone(id, latin, common, parentId, fmaIds, driverName, motionClass, piece, param = 0, side = 0, extraFma = []) {
  const index = BONES.length;
  const parent = parentId === null ? -1 : BY_ID.get(parentId);
  if (parentId !== null && parent === undefined) {
    throw new Error(`Topological order violation in human-skeleton-206: ${id} references unknown/later parent ${parentId}`);
  }
  const driver = CREW_SLOT[driverName];
  if (!Number.isInteger(driver)) {
    throw new Error(`Unknown CREW_SLOT driver '${driverName}' for bone ${id}`);
  }
  const pieceIndex = PIECE_IDX[piece];
  if (!Number.isInteger(pieceIndex)) {
    throw new Error(`Unknown skeleton piece '${piece}' for bone ${id}`);
  }
  const rec = Object.freeze({
    index,
    id,
    latin,
    common,
    parent,
    parentId,
    fmaIds: Object.freeze(Array.isArray(fmaIds) ? fmaIds : [fmaIds]),
    extraFma: Object.freeze(extraFma),
    driver,
    driverName,
    motionClass,
    piece,
    pieceIndex,
    param, // Segment fraction / rib number / digit index / phalanx rank for GPU solver
    side,  // 0 = axial midline, +1 = anatomical left (+X), -1 = anatomical right (-X)
  });
  BONES.push(rec);
  BY_ID.set(id, index);
  return index;
}

// ================================================================================================
// 0..3: PELVIC GIRDLE & CAUDAL AXIAL BASE (4 bones)
// ================================================================================================
addBone('sacrum', 'Os sacrum', 'Sacrum', null, ['FMA16202'], 'pelvis', BONE_MOTION_CLASS.PELVIS, 'pelvis', 0.0, 0);
addBone('coccyx', 'Os coccygis', 'Coccyx (Tailbone)', 'sacrum', ['FMA16202'], 'pelvis', BONE_MOTION_CLASS.PELVIS, 'pelvis', 1.0, 0);
addBone('os_coxae_l', 'Os coxae sinistrum', 'Left hip bone', 'sacrum', ['FMA16587'], 'pelvis', BONE_MOTION_CLASS.PELVIS, 'pelvis', 0.5, 1);
addBone('os_coxae_r', 'Os coxae dextrum', 'Right hip bone', 'sacrum', ['FMA16586'], 'pelvis', BONE_MOTION_CLASS.PELVIS, 'pelvis', 0.5, -1);

// ================================================================================================
// 4..27: ALL 24 INDIVIDUAL ARTICULATED VERTEBRAE (L5..L1, T12..T1, C7..C3, Axis C2, Atlas C1)
// ================================================================================================
const LUMBAR = [
  ['vertebra_L5', 'Vertebra lumbalis V', 'L5 lumbar vertebra', 'FMA13076', 'spine_01', 0.0],
  ['vertebra_L4', 'Vertebra lumbalis IV', 'L4 lumbar vertebra', 'FMA13075', 'spine_01', 0.25],
  ['vertebra_L3', 'Vertebra lumbalis III', 'L3 lumbar vertebra', 'FMA13074', 'spine_01', 0.50],
  ['vertebra_L2', 'Vertebra lumbalis II', 'L2 lumbar vertebra', 'FMA13073', 'spine_02', 0.75],
  ['vertebra_L1', 'Vertebra lumbalis I', 'L1 lumbar vertebra', 'FMA13072', 'spine_02', 1.00],
];
let prevVert = 'sacrum';
for (const [id, latin, common, fma, drv, frac] of LUMBAR) {
  addBone(id, latin, common, prevVert, [fma], drv, BONE_MOTION_CLASS.VERTEBRA_LUMBAR, 'spine_lumbar', frac, 0);
  prevVert = id;
}

const THORACIC = [
  ['vertebra_T12', 'Vertebra thoracica XII', 'T12 thoracic vertebra', 'FMA10081', 'spine_02', 0 / 11],
  ['vertebra_T11', 'Vertebra thoracica XI', 'T11 thoracic vertebra', 'FMA10059', 'spine_02', 1 / 11],
  ['vertebra_T10', 'Vertebra thoracica X', 'T10 thoracic vertebra', 'FMA10037', 'spine_03', 2 / 11],
  ['vertebra_T9', 'Vertebra thoracica IX', 'T9 thoracic vertebra', 'FMA10014', 'spine_03', 3 / 11],
  ['vertebra_T8', 'Vertebra thoracica VIII', 'T8 thoracic vertebra', 'FMA9991', 'spine_03', 4 / 11],
  ['vertebra_T7', 'Vertebra thoracica VII', 'T7 thoracic vertebra', 'FMA9968', 'spine_03', 5 / 11],
  ['vertebra_T6', 'Vertebra thoracica VI', 'T6 thoracic vertebra', 'FMA9945', 'spine_04', 6 / 11],
  ['vertebra_T5', 'Vertebra thoracica V', 'T5 thoracic vertebra', 'FMA9922', 'spine_04', 7 / 11],
  ['vertebra_T4', 'Vertebra thoracica IV', 'T4 thoracic vertebra', 'FMA9248', 'spine_04', 8 / 11],
  ['vertebra_T3', 'Vertebra thoracica III', 'T3 thoracic vertebra', 'FMA9209', 'spine_05', 9 / 11],
  ['vertebra_T2', 'Vertebra thoracica II', 'T2 thoracic vertebra', 'FMA9187', 'spine_05', 10 / 11],
  ['vertebra_T1', 'Vertebra thoracica I', 'T1 thoracic vertebra', 'FMA9165', 'spine_05', 11 / 11],
];
for (const [id, latin, common, fma, drv, frac] of THORACIC) {
  addBone(id, latin, common, prevVert, [fma], drv, BONE_MOTION_CLASS.VERTEBRA_THORACIC, 'spine_thoracic', frac, 0);
  prevVert = id;
}

const CERVICAL = [
  ['vertebra_C7', 'Vertebra cervicalis VII (Vertebra prominens)', 'C7 cervical vertebra', 'FMA12525', 'neck_01', 0 / 6],
  ['vertebra_C6', 'Vertebra cervicalis VI', 'C6 cervical vertebra', 'FMA12524', 'neck_01', 1 / 6],
  ['vertebra_C5', 'Vertebra cervicalis V', 'C5 cervical vertebra', 'FMA12523', 'neck_01', 2 / 6],
  ['vertebra_C4', 'Vertebra cervicalis IV', 'C4 cervical vertebra', 'FMA12522', 'neck_02', 3 / 6],
  ['vertebra_C3', 'Vertebra cervicalis III', 'C3 cervical vertebra', 'FMA12521', 'neck_02', 4 / 6],
  ['axis_C2', 'Axis (Vertebra cervicalis II)', 'C2 Axis vertebra', 'FMA12520', 'neck_02', 5 / 6],
  ['atlas_C1', 'Atlas (Vertebra cervicalis I)', 'C1 Atlas vertebra', 'FMA12519', 'neck_02', 6 / 6],
];
for (const [id, latin, common, fma, drv, frac] of CERVICAL) {
  addBone(id, latin, common, prevVert, [fma], drv, BONE_MOTION_CLASS.VERTEBRA_CERVICAL, 'spine_cervical', frac, 0);
  prevVert = id;
}

// ================================================================================================
// 28..50: ALL 22 SKULL & FACIAL BONES + HYOID (23 bones)
// ================================================================================================
addBone('os_occipitale', 'Os occipitale', 'Occipital bone', 'atlas_C1', ['FMA52735'], 'head', BONE_MOTION_CLASS.CRANIUM, 'skull_cranium', 0, 0);
addBone('os_sphenoidale', 'Os sphenoidale', 'Sphenoid bone', 'os_occipitale', ['FMA52736'], 'head', BONE_MOTION_CLASS.CRANIUM, 'skull_cranium', 0, 0);
addBone('os_ethmoidale', 'Os ethmoidale', 'Ethmoid bone', 'os_occipitale', ['FMA52740'], 'head', BONE_MOTION_CLASS.CRANIUM, 'skull_cranium', 0, 0);
addBone('os_frontale', 'Os frontale', 'Frontal bone', 'os_occipitale', ['FMA52734'], 'head', BONE_MOTION_CLASS.CRANIUM, 'skull_cranium', 0, 0);
addBone('os_parietale_l', 'Os parietale sinistrum', 'Left parietal bone', 'os_occipitale', ['FMA52789'], 'head', BONE_MOTION_CLASS.CRANIUM, 'skull_cranium', 0, 1);
addBone('os_parietale_r', 'Os parietale dextrum', 'Right parietal bone', 'os_occipitale', ['FMA52788'], 'head', BONE_MOTION_CLASS.CRANIUM, 'skull_cranium', 0, -1);
addBone('os_temporale_l', 'Os temporale sinistrum', 'Left temporal bone', 'os_occipitale', ['FMA52739'], 'head', BONE_MOTION_CLASS.CRANIUM, 'skull_cranium', 0, 1);
addBone('os_temporale_r', 'Os temporale dextrum', 'Right temporal bone', 'os_occipitale', ['FMA52738'], 'head', BONE_MOTION_CLASS.CRANIUM, 'skull_cranium', 0, -1);
addBone('maxilla_l', 'Maxilla sinistra', 'Left maxilla', 'os_occipitale', ['FMA53650'], 'head', BONE_MOTION_CLASS.CRANIUM, 'skull_cranium', 0, 1);
addBone('maxilla_r', 'Maxilla dextra', 'Right maxilla', 'os_occipitale', ['FMA53649'], 'head', BONE_MOTION_CLASS.CRANIUM, 'skull_cranium', 0, -1);
addBone('os_zygomaticum_l', 'Os zygomaticum sinistrum', 'Left zygomatic cheekbone', 'os_occipitale', ['FMA52893'], 'head', BONE_MOTION_CLASS.CRANIUM, 'skull_cranium', 0, 1);
addBone('os_zygomaticum_r', 'Os zygomaticum dextrum', 'Right zygomatic cheekbone', 'os_occipitale', ['FMA52892'], 'head', BONE_MOTION_CLASS.CRANIUM, 'skull_cranium', 0, -1);
addBone('os_nasale_l', 'Os nasale sinistrum', 'Left nasal bone', 'os_occipitale', ['FMA53648'], 'head', BONE_MOTION_CLASS.CRANIUM, 'skull_cranium', 0, 1);
addBone('os_nasale_r', 'Os nasale dextrum', 'Right nasal bone', 'os_occipitale', ['FMA53647'], 'head', BONE_MOTION_CLASS.CRANIUM, 'skull_cranium', 0, -1);
addBone('os_lacrimale_l', 'Os lacrimale sinistrum', 'Left lacrimal bone', 'os_occipitale', ['FMA53646'], 'head', BONE_MOTION_CLASS.CRANIUM, 'skull_cranium', 0, 1);
addBone('os_lacrimale_r', 'Os lacrimale dextrum', 'Right lacrimal bone', 'os_occipitale', ['FMA53645'], 'head', BONE_MOTION_CLASS.CRANIUM, 'skull_cranium', 0, -1);
addBone('os_palatinum_l', 'Os palatinum sinistrum', 'Left palatine bone', 'os_occipitale', ['FMA53656'], 'head', BONE_MOTION_CLASS.CRANIUM, 'skull_cranium', 0, 1);
addBone('os_palatinum_r', 'Os palatinum dextrum', 'Right palatine bone', 'os_occipitale', ['FMA53655'], 'head', BONE_MOTION_CLASS.CRANIUM, 'skull_cranium', 0, -1);
addBone('concha_nasalis_inf_l', 'Concha nasalis inferior sinistra', 'Left inferior nasal concha', 'os_occipitale', ['FMA54738'], 'head', BONE_MOTION_CLASS.CRANIUM, 'skull_cranium', 0, 1);
addBone('concha_nasalis_inf_r', 'Concha nasalis inferior dextra', 'Right inferior nasal concha', 'os_occipitale', ['FMA54737'], 'head', BONE_MOTION_CLASS.CRANIUM, 'skull_cranium', 0, -1);
addBone('vomer', 'Vomer', 'Vomer (nasal septum)', 'os_occipitale', ['FMA9710'], 'head', BONE_MOTION_CLASS.CRANIUM, 'skull_cranium', 0, 0);
addBone('mandibula', 'Mandibula', 'Mandible (lower jaw)', 'os_occipitale', ['FMA52748'], 'FACIAL_C_Jaw', BONE_MOTION_CLASS.MANDIBLE, 'skull_mandible', 0, 0);
addBone('os_hyoideum', 'Os hyoideum', 'Hyoid bone', 'vertebra_C4', ['FMA52749'], 'neck_02', BONE_MOTION_CLASS.HYOID, 'spine_cervical', 0, 0);

// ================================================================================================
// 51..77: STERNUM (3 segments) + ALL 24 INDIVIDUAL RIBS (Costae I-XII L/R, with anterior costal cartilages I-VII)
// ================================================================================================
addBone('manubrium_sterni', 'Manubrium sterni', 'Manubrium of sternum', 'vertebra_T2', ['FMA7486'], 'spine_05', BONE_MOTION_CLASS.STERNUM, 'thorax_cage', 0.0, 0);
addBone('corpus_sterni', 'Corpus sterni', 'Body of sternum', 'manubrium_sterni', ['FMA7487'], 'spine_04', BONE_MOTION_CLASS.STERNUM, 'thorax_cage', 0.5, 0);
addBone('processus_xiphoideus', 'Processus xiphoideus', 'Xiphoid process', 'corpus_sterni', ['FMA7488'], 'spine_03', BONE_MOTION_CLASS.STERNUM, 'thorax_cage', 1.0, 0);

const RIBS_L = [
  [1, 'FMA7987', 'FMA8005', 'vertebra_T1', 'spine_05'],
  [2, 'FMA8012', 'FMA8031', 'vertebra_T2', 'spine_05'],
  [3, 'FMA8039', 'FMA8058', 'vertebra_T3', 'spine_05'],
  [4, 'FMA8148', 'FMA8167', 'vertebra_T4', 'spine_04'],
  [5, 'FMA8093', 'FMA8112', 'vertebra_T5', 'spine_04'],
  [6, 'FMA8202', 'FMA8221', 'vertebra_T6', 'spine_04'],
  [7, 'FMA8256', 'FMA8275', 'vertebra_T7', 'spine_03'],
  [8, 'FMA8310', null, 'vertebra_T8', 'spine_03'],
  [9, 'FMA8391', null, 'vertebra_T9', 'spine_03'],
  [10, 'FMA8472', null, 'vertebra_T10', 'spine_03'],
  [11, 'FMA8532', null, 'vertebra_T11', 'spine_02'],
  [12, 'FMA8534', null, 'vertebra_T12', 'spine_02'],
];
const RIBS_R = [
  [1, 'FMA7857', 'FMA7875', 'vertebra_T1', 'spine_05'],
  [2, 'FMA7882', 'FMA7886', 'vertebra_T2', 'spine_05'],
  [3, 'FMA7909', 'FMA7913', 'vertebra_T3', 'spine_05'],
  [4, 'FMA7957', 'FMA7976', 'vertebra_T4', 'spine_04'],
  [5, 'FMA8066', 'FMA8070', 'vertebra_T5', 'spine_04'],
  [6, 'FMA8175', 'FMA8194', 'vertebra_T6', 'spine_04'],
  [7, 'FMA8229', 'FMA8248', 'vertebra_T7', 'spine_03'],
  [8, 'FMA8283', null, 'vertebra_T8', 'spine_03'],
  [9, 'FMA8364', null, 'vertebra_T9', 'spine_03'],
  [10, 'FMA8445', null, 'vertebra_T10', 'spine_03'],
  [11, 'FMA8531', null, 'vertebra_T11', 'spine_02'],
  [12, 'FMA8533', null, 'vertebra_T12', 'spine_02'],
];
for (const [n, fma, cart, parentV, drv] of RIBS_L) {
  const tag = String(n).padStart(2, '0');
  addBone(`costa_${tag}_l`, `Costa ${tag} sinistra`, `Left rib ${n}`, parentV, [fma], drv, BONE_MOTION_CLASS.RIB, 'thorax_cage', n, 1, cart ? [cart] : []);
}
for (const [n, fma, cart, parentV, drv] of RIBS_R) {
  const tag = String(n).padStart(2, '0');
  addBone(`costa_${tag}_r`, `Costa ${tag} dextra`, `Right rib ${n}`, parentV, [fma], drv, BONE_MOTION_CLASS.RIB, 'thorax_cage', n, -1, cart ? [cart] : []);
}

// ================================================================================================
// 78..141: BOTH PECTORAL GIRDLES & UPPER LIMBS (32 bones x 2 = 64 individual bones!)
// ================================================================================================
function addUpperLimb(side) {
  const L = side === 1;
  const s = L ? 'l' : 'r';
  const S = L ? 'Left' : 'Right';
  const lat = L ? 'sinistra' : 'dextra';
  const latM = L ? 'sinister' : 'dexter';
  const latN = L ? 'sinistrum' : 'dextrum';

  addBone(`clavicula_${s}`, `Clavicula ${lat}`, `${S} clavicle`, 'manubrium_sterni', [L ? 'FMA13323' : 'FMA13322'], `clavicle_${s}`, BONE_MOTION_CLASS.CLAVICLE, `pectoral_${s}`, 0, side);
  addBone(`scapula_${s}`, `Scapula ${lat}`, `${S} shoulder blade (scapula)`, `clavicula_${s}`, [L ? 'FMA13396' : 'FMA13395'], `clavicle_${s}`, BONE_MOTION_CLASS.SCAPULA, `pectoral_${s}`, 1, side);
  addBone(`humerus_${s}`, `Humerus ${latM}`, `${S} humerus`, `scapula_${s}`, [L ? 'FMA23131' : 'FMA23130'], `upperarm_${s}`, BONE_MOTION_CLASS.HUMERUS, `upperarm_${s}`, 0, side);
  addBone(`ulna_${s}`, `Ulna ${lat}`, `${S} ulna`, `humerus_${s}`, [L ? 'FMA23468' : 'FMA23467'], `lowerarm_${s}`, BONE_MOTION_CLASS.ULNA, `forearm_${s}`, 0, side);
  addBone(`radius_${s}`, `Radius ${latM}`, `${S} radius`, `humerus_${s}`, [L ? 'FMA23465' : 'FMA23464'], `lowerarm_twist_01_${s}`, BONE_MOTION_CLASS.RADIUS, `forearm_${s}`, 1, side);

  // 8 individual wrist carpal bones (proximal row -> distal row)
  addBone(`scaphoideum_${s}`, `Os scaphoideum ${latN}`, `${S} scaphoid`, `radius_${s}`, [L ? 'FMA24436' : 'FMA24435'], `hand_${s}`, BONE_MOTION_CLASS.CARPAL_PROX, `hand_${s}`, 0, side);
  addBone(`lunatum_${s}`, `Os lunatum ${latN}`, `${S} lunate`, `radius_${s}`, [L ? 'FMA24438' : 'FMA24437'], `hand_${s}`, BONE_MOTION_CLASS.CARPAL_PROX, `hand_${s}`, 1, side);
  addBone(`triquetrum_${s}`, `Os triquetrum ${latN}`, `${S} triquetral`, `radius_${s}`, [L ? 'FMA24440' : 'FMA24439'], `hand_${s}`, BONE_MOTION_CLASS.CARPAL_PROX, `hand_${s}`, 2, side);
  addBone(`pisiforme_${s}`, `Os pisiforme ${latN}`, `${S} pisiform`, `triquetrum_${s}`, [L ? 'FMA24442' : 'FMA24441'], `hand_${s}`, BONE_MOTION_CLASS.CARPAL_PROX, `hand_${s}`, 3, side);
  addBone(`trapezium_${s}`, `Os trapezium ${latN}`, `${S} trapezium`, `scaphoideum_${s}`, [L ? 'FMA24444' : 'FMA24443'], `hand_${s}`, BONE_MOTION_CLASS.CARPAL_DIST, `hand_${s}`, 0, side);
  addBone(`trapezoideum_${s}`, `Os trapezoideum ${latN}`, `${S} trapezoid`, `scaphoideum_${s}`, [L ? 'FMA24445' : 'FMA23725'], `hand_${s}`, BONE_MOTION_CLASS.CARPAL_DIST, `hand_${s}`, 1, side);
  addBone(`capitatum_${s}`, `Os capitatum ${latN}`, `${S} capitate`, `lunatum_${s}`, [L ? 'FMA24447' : 'FMA24446'], `hand_${s}`, BONE_MOTION_CLASS.CARPAL_DIST, `hand_${s}`, 2, side);
  addBone(`hamatum_${s}`, `Os hamatum ${latN}`, `${S} hamate`, `triquetrum_${s}`, [L ? 'FMA24449' : 'FMA24448'], `hand_${s}`, BONE_MOTION_CLASS.CARPAL_DIST, `hand_${s}`, 3, side);

  // 5 metacarpals
  addBone(`metacarpale_1_${s}`, `Os metacarpi I ${latN}`, `${S} 1st metacarpal (thumb)`, `trapezium_${s}`, [L ? 'FMA24465' : 'FMA24464'], `thumb_01_${s}`, BONE_MOTION_CLASS.METACARPAL, `hand_${s}`, 1, side);
  addBone(`metacarpale_2_${s}`, `Os metacarpi II ${latN}`, `${S} 2nd metacarpal (index)`, `trapezoideum_${s}`, [L ? 'FMA24467' : 'FMA24466'], `index_metacarpal_${s}`, BONE_MOTION_CLASS.METACARPAL, `hand_${s}`, 2, side);
  addBone(`metacarpale_3_${s}`, `Os metacarpi III ${latN}`, `${S} 3rd metacarpal (middle)`, `capitatum_${s}`, [L ? 'FMA24469' : 'FMA24468'], `middle_metacarpal_${s}`, BONE_MOTION_CLASS.METACARPAL, `hand_${s}`, 3, side);
  addBone(`metacarpale_4_${s}`, `Os metacarpi IV ${latN}`, `${S} 4th metacarpal (ring)`, `hamatum_${s}`, [L ? 'FMA24471' : 'FMA24470'], `ring_metacarpal_${s}`, BONE_MOTION_CLASS.METACARPAL, `hand_${s}`, 4, side);
  addBone(`metacarpale_5_${s}`, `Os metacarpi V ${latN}`, `${S} 5th metacarpal (little)`, `hamatum_${s}`, [L ? 'FMA24473' : 'FMA24472'], `pinky_metacarpal_${s}`, BONE_MOTION_CLASS.METACARPAL, `hand_${s}`, 5, side);

  // 14 individual finger phalanges (thumb: 2; index/middle/ring/little: 3 each)
  // param = digit * 10 + rank (1=proximal, 2=middle, 3=distal)
  addBone(`phalanx_prox_1_${s}`, `Phalanx proximalis pollicis ${lat}`, `${S} thumb proximal phalanx`, `metacarpale_1_${s}`, [L ? 'FMA65470' : 'FMA24450'], `thumb_02_${s}`, BONE_MOTION_CLASS.FINGER_PHALANX, `hand_${s}`, 11, side);
  addBone(`phalanx_dist_1_${s}`, `Phalanx distalis pollicis ${lat}`, `${S} thumb distal phalanx`, `phalanx_prox_1_${s}`, [L ? 'FMA23951' : 'FMA24459'], `thumb_03_${s}`, BONE_MOTION_CLASS.FINGER_PHALANX, `hand_${s}`, 13, side);

  const FINGERS = [
    [2, 'index', 'indicis', 'index finger', L ? 'FMA71915' : 'FMA24451', L ? 'FMA23938' : 'FMA24455', L ? 'FMA23953' : 'FMA24460'],
    [3, 'middle', 'digiti medii', 'middle finger', L ? 'FMA71908' : 'FMA24452', L ? 'FMA23940' : 'FMA24456', L ? 'FMA23955' : 'FMA24461'],
    [4, 'ring', 'digiti anularis', 'ring finger', L ? 'FMA71916' : 'FMA24453', L ? 'FMA23942' : 'FMA24457', L ? 'FMA23957' : 'FMA24462'],
    [5, 'pinky', 'digiti minimi', 'little finger', L ? 'FMA66791' : 'FMA24454', L ? 'FMA23944' : 'FMA24458', L ? 'FMA23959' : 'FMA24463'],
  ];
  for (const [d, drvBase, latDig, label, fProx, fMed, fDist] of FINGERS) {
    addBone(`phalanx_prox_${d}_${s}`, `Phalanx proximalis ${latDig} ${lat}`, `${S} ${label} proximal phalanx`, `metacarpale_${d}_${s}`, [fProx], `${drvBase}_01_${s}`, BONE_MOTION_CLASS.FINGER_PHALANX, `hand_${s}`, d * 10 + 1, side);
    addBone(`phalanx_med_${d}_${s}`, `Phalanx media ${latDig} ${lat}`, `${S} ${label} middle phalanx`, `phalanx_prox_${d}_${s}`, [fMed], `${drvBase}_02_${s}`, BONE_MOTION_CLASS.FINGER_PHALANX, `hand_${s}`, d * 10 + 2, side);
    addBone(`phalanx_dist_${d}_${s}`, `Phalanx distalis ${latDig} ${lat}`, `${S} ${label} distal phalanx`, `phalanx_med_${d}_${s}`, [fDist], `${drvBase}_03_${s}`, BONE_MOTION_CLASS.FINGER_PHALANX, `hand_${s}`, d * 10 + 3, side);
  }
}
addUpperLimb(1);
addUpperLimb(-1);

// ================================================================================================
// 142..201: BOTH LOWER LIMBS & FEET (30 bones x 2 = 60 individual bones!)
// ================================================================================================
function addLowerLimb(side) {
  const L = side === 1;
  const s = L ? 'l' : 'r';
  const S = L ? 'Left' : 'Right';
  const lat = L ? 'sinistra' : 'dextra';
  const latM = L ? 'sinister' : 'dexter';
  const latN = L ? 'sinistrum' : 'dextrum';

  addBone(`femur_${s}`, `Femur ${latN}`, `${S} femur`, `os_coxae_${s}`, [L ? 'FMA24475' : 'FMA24474'], `thigh_${s}`, BONE_MOTION_CLASS.FEMUR, `thigh_${s}`, 0, side);
  addBone(`patella_${s}`, `Patella ${lat}`, `${S} patella (kneecap)`, `femur_${s}`, [L ? 'FMA24487' : 'FMA24486'], `calf_${s}`, BONE_MOTION_CLASS.PATELLA, `thigh_${s}`, 1, side);
  addBone(`tibia_${s}`, `Tibia ${lat}`, `${S} tibia`, `femur_${s}`, [L ? 'FMA24478' : 'FMA24477'], `calf_${s}`, BONE_MOTION_CLASS.TIBIA, `shin_${s}`, 0, side);
  addBone(`fibula_${s}`, `Fibula ${lat}`, `${S} fibula`, `tibia_${s}`, [L ? 'FMA24481' : 'FMA24480'], `calf_${s}`, BONE_MOTION_CLASS.FIBULA, `shin_${s}`, 1, side);

  // 7 individual tarsal bones (ankle & midfoot arch)
  addBone(`talus_${s}`, `Talus ${latM}`, `${S} talus`, `tibia_${s}`, [L ? 'FMA24483' : 'FMA24482'], `foot_${s}`, BONE_MOTION_CLASS.TARSAL_ANKLE, `foot_${s}`, 0, side);
  addBone(`calcaneus_${s}`, `Calcaneus ${latM}`, `${S} calcaneus (heel bone)`, `talus_${s}`, [L ? 'FMA24498' : 'FMA24497'], `foot_${s}`, BONE_MOTION_CLASS.TARSAL_SUBTALAR, `foot_${s}`, 0, side);
  addBone(`naviculare_${s}`, `Os naviculare ${latN}`, `${S} navicular`, `talus_${s}`, [L ? 'FMA24501' : 'FMA24500'], `foot_${s}`, BONE_MOTION_CLASS.TARSAL_SUBTALAR, `foot_${s}`, 1, side);
  addBone(`cuboideum_${s}`, `Os cuboideum ${latN}`, `${S} cuboid`, `calcaneus_${s}`, [L ? 'FMA24529' : 'FMA24528'], `foot_${s}`, BONE_MOTION_CLASS.TARSAL_SUBTALAR, `foot_${s}`, 2, side);
  addBone(`cuneiforme_med_${s}`, `Os cuneiforme mediale ${latN}`, `${S} medial cuneiform`, `naviculare_${s}`, [L ? 'FMA24522' : 'FMA24521'], `foot_${s}`, BONE_MOTION_CLASS.TARSAL_SUBTALAR, `foot_${s}`, 3, side);
  addBone(`cuneiforme_intermed_${s}`, `Os cuneiforme intermedium ${latN}`, `${S} intermediate cuneiform`, `naviculare_${s}`, [L ? 'FMA24524' : 'FMA24523'], `foot_${s}`, BONE_MOTION_CLASS.TARSAL_SUBTALAR, `foot_${s}`, 4, side);
  addBone(`cuneiforme_lat_${s}`, `Os cuneiforme laterale ${latN}`, `${S} lateral cuneiform`, `naviculare_${s}`, [L ? 'FMA24526' : 'FMA24525'], `foot_${s}`, BONE_MOTION_CLASS.TARSAL_SUBTALAR, `foot_${s}`, 5, side);

  // 5 metatarsals
  addBone(`metatarsale_1_${s}`, `Os metatarsi I ${latN}`, `${S} 1st metatarsal`, `cuneiforme_med_${s}`, [L ? 'FMA24508' : 'FMA24507'], `foot_${s}`, BONE_MOTION_CLASS.METATARSAL, `foot_${s}`, 1, side);
  addBone(`metatarsale_2_${s}`, `Os metatarsi II ${latN}`, `${S} 2nd metatarsal`, `cuneiforme_intermed_${s}`, [L ? 'FMA24510' : 'FMA24509'], `foot_${s}`, BONE_MOTION_CLASS.METATARSAL, `foot_${s}`, 2, side);
  addBone(`metatarsale_3_${s}`, `Os metatarsi III ${latN}`, `${S} 3rd metatarsal`, `cuneiforme_lat_${s}`, [L ? 'FMA24512' : 'FMA24511'], `foot_${s}`, BONE_MOTION_CLASS.METATARSAL, `foot_${s}`, 3, side);
  addBone(`metatarsale_4_${s}`, `Os metatarsi IV ${latN}`, `${S} 4th metatarsal`, `cuboideum_${s}`, [L ? 'FMA24514' : 'FMA24513'], `foot_${s}`, BONE_MOTION_CLASS.METATARSAL, `foot_${s}`, 4, side);
  addBone(`metatarsale_5_${s}`, `Os metatarsi V ${latN}`, `${S} 5th metatarsal`, `cuboideum_${s}`, [L ? 'FMA24516' : 'FMA24515'], `foot_${s}`, BONE_MOTION_CLASS.METATARSAL, `foot_${s}`, 5, side);

  // 14 individual toe phalanges (hallux: 2; toes II-V: 3 each)
  addBone(`phalanx_pedis_prox_1_${s}`, `Phalanx proximalis hallucis ${lat}`, `${S} great toe proximal phalanx`, `metatarsale_1_${s}`, [L ? 'FMA43254' : 'FMA43253'], `ball_${s}`, BONE_MOTION_CLASS.TOE_PHALANX, `foot_${s}`, 11, side);
  addBone(`phalanx_pedis_dist_1_${s}`, `Phalanx distalis hallucis ${lat}`, `${S} great toe distal phalanx`, `phalanx_pedis_prox_1_${s}`, [L ? 'FMA32651' : 'FMA32650'], `ball_${s}`, BONE_MOTION_CLASS.TOE_PHALANX, `foot_${s}`, 13, side);

  const TOES = [
    [2, 'digiti II pedis', '2nd toe', L ? 'FMA32635' : 'FMA32634', L ? 'FMA32643' : 'FMA32642', L ? 'FMA32653' : 'FMA32652'],
    [3, 'digiti III pedis', '3rd toe', L ? 'FMA32637' : 'FMA32636', L ? 'FMA32645' : 'FMA32644', L ? 'FMA32655' : 'FMA32654'],
    [4, 'digiti IV pedis', '4th toe', L ? 'FMA32639' : 'FMA32638', L ? 'FMA32647' : 'FMA32646', L ? 'FMA32657' : 'FMA32656'],
    [5, 'digiti minimi pedis', 'little toe', L ? 'FMA32641' : 'FMA32640', L ? 'FMA230988' : 'FMA230986', L ? 'FMA32659' : 'FMA32658'],
  ];
  for (const [d, latToe, label, fProx, fMed, fDist] of TOES) {
    addBone(`phalanx_pedis_prox_${d}_${s}`, `Phalanx proximalis ${latToe} ${lat}`, `${S} ${label} proximal phalanx`, `metatarsale_${d}_${s}`, [fProx], `ball_${s}`, BONE_MOTION_CLASS.TOE_PHALANX, `foot_${s}`, d * 10 + 1, side);
    addBone(`phalanx_pedis_med_${d}_${s}`, `Phalanx media ${latToe} ${lat}`, `${S} ${label} middle phalanx`, `phalanx_pedis_prox_${d}_${s}`, [fMed], `ball_${s}`, BONE_MOTION_CLASS.TOE_PHALANX, `foot_${s}`, d * 10 + 2, side);
    addBone(`phalanx_pedis_dist_${d}_${s}`, `Phalanx distalis ${latToe} ${lat}`, `${S} ${label} distal phalanx`, `phalanx_pedis_med_${d}_${s}`, [fDist], `ball_${s}`, BONE_MOTION_CLASS.TOE_PHALANX, `foot_${s}`, d * 10 + 3, side);
  }
}
addLowerLimb(1);
addLowerLimb(-1);

// ================================================================================================
// 202..229: ALL 28 PERMANENT HUMAN TEETH (BodyParts3D v4.0 isa MRI/CT meshes FJ1254..FJ1281)
// 14 maxillary (upper) teeth riding maxilla_l/r + head, 14 mandibular (lower) teeth riding mandibula + FACIAL_C_Jaw.
// param = dental rank 1..7 (1=central incisor, 2=lateral incisor, 3=canine, 4=1st premolar, 5=2nd premolar, 6=1st molar, 7=2nd molar).
// ================================================================================================
const UPPER_TEETH = [
  // [rank, code, latinName, commonName, side, fmaId, fjElem]
  [1, 'i1', 'Dens incisivus medialis superior sinister', 'Upper left central incisor', 1, 'FMA55682', 'FJ1265'],
  [2, 'i2', 'Dens incisivus lateralis superior sinister', 'Upper left lateral incisor', 1, 'FMA55683', 'FJ1266'],
  [3, 'c',  'Dens caninus superior sinister', 'Upper left canine', 1, 'FMA55799', 'FJ1267'],
  [4, 'p1', 'Dens praemolaris primus superior sinister', 'Upper left 1st premolar', 1, 'FMA55690', 'FJ1262'],
  [5, 'p2', 'Dens praemolaris secundus superior sinister', 'Upper left 2nd premolar', 1, 'FMA55691', 'FJ1264'],
  [6, 'm1', 'Dens molaris primus superior sinister', 'Upper left 1st molar', 1, 'FMA55699', 'FJ1261'],
  [7, 'm2', 'Dens molaris secundus superior sinister', 'Upper left 2nd molar', 1, 'FMA55700', 'FJ1263'],
  [1, 'i1', 'Dens incisivus medialis superior dexter', 'Upper right central incisor', -1, 'FMA55681', 'FJ1279'],
  [2, 'i2', 'Dens incisivus lateralis superior dexter', 'Upper right lateral incisor', -1, 'FMA55680', 'FJ1280'],
  [3, 'c',  'Dens caninus superior dexter', 'Upper right canine', -1, 'FMA55798', 'FJ1281'],
  [4, 'p1', 'Dens praemolaris primus superior dexter', 'Upper right 1st premolar', -1, 'FMA55689', 'FJ1277'],
  [5, 'p2', 'Dens praemolaris secundus superior dexter', 'Upper right 2nd premolar', -1, 'FMA55688', 'FJ1278'],
  [6, 'm1', 'Dens molaris primus superior dexter', 'Upper right 1st molar', -1, 'FMA55698', 'FJ1276'],
  [7, 'm2', 'Dens molaris secundus superior dexter', 'Upper right 2nd molar', -1, 'FMA55697', 'FJ1275'],
];
for (const [rank, code, latin, common, side, fma, fj] of UPPER_TEETH) {
  const s = side > 0 ? 'l' : 'r';
  addBone(`tooth_u_${code}_${s}`, latin, common, `maxilla_${s}`, [fma], 'head', BONE_MOTION_CLASS.TOOTH_UPPER, 'skull_cranium', rank, side, [fj]);
}

const LOWER_TEETH = [
  [1, 'i1', 'Dens incisivus medialis inferior sinister', 'Lower left central incisor', 1, 'FMA57143', 'FJ1258'],
  [2, 'i2', 'Dens incisivus lateralis inferior sinister', 'Lower left lateral incisor', 1, 'FMA57141', 'FJ1259'],
  [3, 'c',  'Dens caninus inferior sinister', 'Lower left canine', 1, 'FMA55687', 'FJ1260'],
  [4, 'p1', 'Dens praemolaris primus inferior sinister', 'Lower left 1st premolar', 1, 'FMA55693', 'FJ1255'],
  [5, 'p2', 'Dens praemolaris secundus inferior sinister', 'Lower left 2nd premolar', 1, 'FMA55692', 'FJ1257'],
  [6, 'm1', 'Dens molaris primus inferior sinister', 'Lower left 1st molar', 1, 'FMA55704', 'FJ1254'],
  [7, 'm2', 'Dens molaris secundus inferior sinister', 'Lower left 2nd molar', 1, 'FMA55703', 'FJ1256'],
  [1, 'i1', 'Dens incisivus medialis inferior dexter', 'Lower right central incisor', -1, 'FMA57142', 'FJ1272'],
  [2, 'i2', 'Dens incisivus lateralis inferior dexter', 'Lower right lateral incisor', -1, 'FMA57140', 'FJ1273'],
  [3, 'c',  'Dens caninus inferior dexter', 'Lower right canine', -1, 'FMA55686', 'FJ1274'],
  [4, 'p1', 'Dens praemolaris primus inferior dexter', 'Lower right 1st premolar', -1, 'FMA55694', 'FJ1269'],
  [5, 'p2', 'Dens praemolaris secundus inferior dexter', 'Lower right 2nd premolar', -1, 'FMA55695', 'FJ1271'],
  [6, 'm1', 'Dens molaris primus inferior dexter', 'Lower right 1st molar', -1, 'FMA55705', 'FJ1268'],
  [7, 'm2', 'Dens molaris secundus inferior dexter', 'Lower right 2nd molar', -1, 'FMA55706', 'FJ1270'],
];
for (const [rank, code, latin, common, side, fma, fj] of LOWER_TEETH) {
  const s = side > 0 ? 'l' : 'r';
  addBone(`tooth_l_${code}_${s}`, latin, common, 'mandibula', [fma], 'FACIAL_C_Jaw', BONE_MOTION_CLASS.TOOTH_LOWER, 'skull_mandible', rank, side, [fj]);
}

// 6 auditory middle-ear ossicles hosted inside os_temporale_l/r (completes classical 206 adult human bone count: 202 - 2 + 6 = 206).
export const HUMAN_AUDITORY_OSSICLES = Object.freeze([
  Object.freeze({ id: 'malleus_l', latin: 'Malleus sinister', hostBone: 'os_temporale_l', fmaId: 'FMA52754' }),
  Object.freeze({ id: 'incus_l', latin: 'Incus sinistra', hostBone: 'os_temporale_l', fmaId: 'FMA52755' }),
  Object.freeze({ id: 'stapes_l', latin: 'Stapes sinister', hostBone: 'os_temporale_l', fmaId: 'FMA52756' }),
  Object.freeze({ id: 'malleus_r', latin: 'Malleus dexter', hostBone: 'os_temporale_r', fmaId: 'FMA52751' }),
  Object.freeze({ id: 'incus_r', latin: 'Incus dextra', hostBone: 'os_temporale_r', fmaId: 'FMA52752' }),
  Object.freeze({ id: 'stapes_r', latin: 'Stapes dexter', hostBone: 'os_temporale_r', fmaId: 'FMA52753' }),
]);

export const HUMAN_SKELETON_BONES = Object.freeze(BONES);
export const HUMAN_BONE_COUNT = HUMAN_SKELETON_BONES.length; // 230 articulated GPU joints (202 macroscopic bones + 28 permanent teeth, <= 255)
export const HUMAN_BONE_SLOT = Object.freeze(Object.fromEntries(HUMAN_SKELETON_BONES.map((b) => [b.id, b.index])));
export const HUMAN_BONE_PARENTS = Object.freeze(HUMAN_SKELETON_BONES.map((b) => b.parent));
export const HUMAN_BONE_DRIVERS = Object.freeze(HUMAN_SKELETON_BONES.map((b) => b.driver));

// Verify exact classical 206 osteological + 28 permanent dentition accounting at module load.
if (
  HUMAN_BONE_COUNT !== HUMAN_MACROSCOPIC_BONE_COUNT + HUMAN_PERMANENT_TEETH_COUNT
  || (HUMAN_MACROSCOPIC_BONE_COUNT - 2 + HUMAN_AUDITORY_OSSICLES.length) !== HUMAN_SKELETON_CLASSICAL_BONES
) {
  throw new Error(`Invalid human skeleton count: ${HUMAN_BONE_COUNT} joints (${HUMAN_MACROSCOPIC_BONE_COUNT} bones + ${HUMAN_PERMANENT_TEETH_COUNT} teeth + ${HUMAN_AUDITORY_OSSICLES.length} ossicles)`);
}
