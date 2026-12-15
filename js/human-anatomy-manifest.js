// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Canonical Human Anatomical Parts Manifest (Terminologia Anatomica + BodyParts3D v4.0 FMA IDs).
// Anatomical counterpart to js/ship-part-taxonomy.js and bit-exact mirror of forestmodeler/gardenplans/human_anatomy.py.
// Governs every osteological bone, sensory organ, integument zone, and mimetic facial muscle with 5 physical scaling laws:
//   1. 'osteological-length'   - Long bones & vertebral segments lengthen along their bone axis, keeping joints spherical.
//   2. 'allometric-girth'      - Thoracic cage, clavicula & pelvis expand from midline while carrying distal limb pivots.
//   3. 'craniofacial-landmark' - Cranial vault & facial osteological plates deform around anatomical landmarks + allometry.
//   4. 'fixed-organ'           - Sensory/dental organs (24 mm oculus globe) translate with their socket without stretching.
//   5. 'soft-tissue-envelope'  - Muscles, fat pads, lips, auricles & hair ride bone origin->insertion attachments.
import { CREW_JOINT_NAMES, CREW_SLOT } from './crew-skeleton.js';

export const FIXED_OCULUS_DIAMETER_M = 0.024;

export const ANATOMICAL_SCALING_MODES = Object.freeze({
  'osteological-length': Object.freeze({
    id: 'osteological-length',
    code: 1,
    label: 'Osteological Axial Length',
    description: 'Long bones and vertebral segments lengthen along their bone axis while preserving joint sphericity.',
  }),
  'allometric-girth': Object.freeze({
    id: 'allometric-girth',
    code: 2,
    label: 'Allometric Girdle & Cage Girth',
    description: 'Clavicular, thoracic, and pelvic frames expand laterally/sagittally from midline while carrying child limb pivots.',
  }),
  'craniofacial-landmark': Object.freeze({
    id: 'craniofacial-landmark',
    code: 3,
    label: 'Craniofacial Landmark Morph',
    description: 'Neurocranial and viscerocranial plates deform around anatomical landmarks with pediatric cranial allometry.',
  }),
  'fixed-organ': Object.freeze({
    id: 'fixed-organ',
    code: 4,
    label: 'Fixed-Scale Sensory Organ',
    description: 'Optical and dental organs (24 mm oculus globe) translate with their bony socket without non-physical stretching.',
  }),
  'soft-tissue-envelope': Object.freeze({
    id: 'soft-tissue-envelope',
    code: 5,
    label: 'Soft-Tissue & Musculature Envelope',
    description: 'Muscles, fat pads, lips, auricles, and hair follicles ride bone origin->insertion anchors and contract physically.',
  }),
});

function humanAnatomyPart(
  id, latinName, commonName, category, subAssembly, layer, scalingMode, parentPart,
  fmaIds, crewJointNames, genomeDrivers, ballisticZone, clothingAnchor, description,
) {
  const mode = ANATOMICAL_SCALING_MODES[scalingMode];
  if (!mode) throw new Error(`Unknown anatomical scaling mode: ${scalingMode}`);
  return Object.freeze({
    id,
    latinName,
    commonName,
    category,
    subAssembly,
    layer,
    scalingMode,
    scalingModeCode: mode.code,
    parentPart,
    fmaIds: Object.freeze(fmaIds),
    crewJointNames: Object.freeze(crewJointNames),
    crewJointSlots: Object.freeze(crewJointNames.map((n) => CREW_SLOT[n]).filter((s) => Number.isInteger(s))),
    genomeDrivers: Object.freeze(genomeDrivers),
    ballisticZone,
    clothingAnchor,
    description,
  });
}

const HUMAN_ANATOMY_ENTRIES = [
  // Axial skeleton
  humanAnatomyPart('cingulum_inf.pelvis', 'Pelvis ossea (Os coxae et Sacrum)', 'Pelvis', 'cingulum_inf', 'axial-trunk', 0,
    'allometric-girth', null, ['FMA16580', 'FMA20226', 'FMA20227', 'FMA16202'], ['root', 'pelvis'],
    ['biiliac_pelvis', 'skeletal_robusticity', 'gynoid_android_fat', 'y_sry_virilization'], 'abdomen', 'waist',
    'Root pelvic girdle carrying hip sockets and sacrum.'),
  humanAnatomyPart('columna.lumbalis', 'Vertebrae lumbales (L1-L5)', 'Lumbar spine', 'columna', 'axial-trunk', 0,
    'osteological-length', 'cingulum_inf.pelvis', ['FMA16203'], ['spine_01', 'spine_02'],
    ['stature_axial', 'limb_allometry', 'endomorphy_adiposity', 'gynoid_android_fat'], 'abdomen', 'waist',
    'Lower lumbar vertebral column and abdominal trunk core.'),
  humanAnatomyPart('columna.thoracica', 'Vertebrae thoracicae (T1-T12)', 'Thoracic spine', 'columna', 'axial-trunk', 0,
    'osteological-length', 'columna.lumbalis', ['FMA9140'], ['spine_03', 'spine_04', 'spine_05'],
    ['stature_axial', 'limb_allometry', 'thoracic_depth', 'y_shox_stature_mod'], 'thorax', 'torso',
    'Upper thoracic spine supporting the ribcage and pectoral girdle.'),
  humanAnatomyPart('thorax.sternum', 'Sternum', 'Breastbone', 'thorax', 'axial-trunk', 0,
    'allometric-girth', 'columna.thoracica', ['FMA7485'], ['spine_04'],
    ['thoracic_depth', 'biacromial_clavicula', 'skeletal_robusticity'], 'thorax', 'torso',
    'Anterior thoracic plate anchoring clavicles and costal cartilages.'),
  humanAnatomyPart('thorax.costae', 'Costae (I-XII)', 'Ribcage', 'thorax', 'axial-trunk', 0,
    'allometric-girth', 'columna.thoracica', ['FMA7480'], ['spine_03', 'spine_04'],
    ['thoracic_depth', 'biacromial_clavicula', 'mesomorphy_muscle', 'endomorphy_adiposity'], 'thorax', 'torso',
    'Bony thoracic cage driving chest depth and breathing expansion.'),
  humanAnatomyPart('columna.cervicalis', 'Vertebrae cervicales (C1-C7)', 'Cervical spine / Neck', 'columna', 'axial-trunk', 0,
    'osteological-length', 'columna.thoracica', ['FMA24138'], ['neck_01', 'neck_02'],
    ['cervical_length', 'stature_axial', 'mesomorphy_muscle', 'y_sry_virilization'], 'neck', 'collar',
    'Cervical column supporting cranial articulation and gaze rotation.'),

  // Neurocranium & Viscerocranium
  humanAnatomyPart('cranium.calvaria', 'Cranium (Calvaria et Basis cranii)', 'Cranial vault / Skull', 'neurocranium', 'head-craniofacial', 0,
    'craniofacial-landmark', 'columna.cervicalis', ['FMA53672'], ['head'],
    ['cephalic_index', 'facial_height_index', 'skeletal_robusticity'], 'head', 'crown',
    'Neurocranial vault governing cranial width-to-depth cephalic index.'),
  humanAnatomyPart('cranium.frontale', 'Os frontale (Glabella et Arcus superciliaris)', 'Forehead & Brow ridge', 'neurocranium', 'head-craniofacial', 0,
    'craniofacial-landmark', 'cranium.calvaria', ['FMA52734'], ['head', 'FACIAL_L_Brow', 'FACIAL_R_Brow'],
    ['frontal_bossing', 'supraorbital_brow', 'x_androgen_receptor', 'y_sry_virilization'], 'head', 'crown',
    'Frontal bone plate, brow ridge prominence, and glabella landmark.'),
  humanAnatomyPart('viscerocranium.nasale', 'Os nasale et Cartilagines nasi', 'Nose', 'viscerocranium', 'head-craniofacial', 0,
    'craniofacial-landmark', 'cranium.calvaria', ['FMA53648', 'FMA53647'], ['head'],
    ['nasal_bridge_height', 'nasal_dorsum_profile', 'nasal_tip_projection', 'nasal_alae_width'], 'head', 'face',
    'Nasal bridge bone, dorsum curvature, tip projection, and alar width.'),
  humanAnatomyPart('viscerocranium.zygoma_l', 'Os zygomaticum sinistrum', 'Left cheekbone', 'viscerocranium', 'head-craniofacial', 0,
    'craniofacial-landmark', 'cranium.calvaria', ['FMA52893'], ['head'],
    ['zygomatic_prominence', 'cephalic_index', 'buccinator_malar_fat'], 'head', 'face',
    'Left zygomatic arch and malar eminence.'),
  humanAnatomyPart('viscerocranium.zygoma_r', 'Os zygomaticum dextrum', 'Right cheekbone', 'viscerocranium', 'head-craniofacial', 0,
    'craniofacial-landmark', 'cranium.calvaria', ['FMA52892'], ['head'],
    ['zygomatic_prominence', 'cephalic_index', 'buccinator_malar_fat'], 'head', 'face',
    'Right zygomatic arch and malar eminence.'),
  humanAnatomyPart('viscerocranium.maxilla', 'Maxilla', 'Upper jaw / Midface', 'viscerocranium', 'head-craniofacial', 0,
    'craniofacial-landmark', 'cranium.calvaria', ['FMA53650', 'FMA53649'], ['head', 'FACIAL_C_LipUpper'],
    ['maxillary_prognathism', 'facial_height_index', 'vermilion_lip_fullness'], 'head', 'face',
    'Maxillary alveolar arch, subnasal philtrum, and midface projection.'),
  humanAnatomyPart('viscerocranium.mandibula', 'Mandibula (Corpus, Ramus et Mentum)', 'Lower jaw & Chin', 'viscerocranium', 'head-craniofacial', 0,
    'craniofacial-landmark', 'cranium.calvaria', ['FMA52748'], ['FACIAL_C_Jaw'],
    ['mandibular_breadth', 'mental_chin_form', 'facial_height_index', 'x_androgen_receptor', 'y_sry_virilization'], 'head', 'face',
    'TMJ-hinged lower jaw, gonial angles, and mental chin protuberance.'),

  // Sensory & Oral organs
  humanAnatomyPart('organa.oculus_l', 'Bulbus oculi sinister', 'Left eyeball', 'organa', 'head-craniofacial', 2,
    'fixed-organ', 'cranium.calvaria', ['FMA12515'], ['FACIAL_L_Eye'],
    ['interocular_spacing', 'palpebral_aperture', 'iris_eumelanin', 'iris_pheomelanin_ring'], 'head', null,
    'Fixed 24 mm left ocular globe translating with orbital socket; carries genomic iris.'),
  humanAnatomyPart('organa.oculus_r', 'Bulbus oculi dexter', 'Right eyeball', 'organa', 'head-craniofacial', 2,
    'fixed-organ', 'cranium.calvaria', ['FMA12514'], ['FACIAL_R_Eye'],
    ['interocular_spacing', 'palpebral_aperture', 'iris_eumelanin', 'iris_pheomelanin_ring'], 'head', null,
    'Fixed 24 mm right ocular globe translating with orbital socket; carries genomic iris.'),
  humanAnatomyPart('organa.auricula_l', 'Auricula sinistra', 'Left outer ear', 'organa', 'head-craniofacial', 2,
    'soft-tissue-envelope', 'cranium.calvaria', ['FMA56580'], ['head'],
    ['auricula_form', 'cephalic_index'], 'head', null, 'Left outer ear pinna.'),
  humanAnatomyPart('organa.auricula_r', 'Auricula dextra', 'Right outer ear', 'organa', 'head-craniofacial', 2,
    'soft-tissue-envelope', 'cranium.calvaria', ['FMA56581'], ['head'],
    ['auricula_form', 'cephalic_index'], 'head', null, 'Right outer ear pinna.'),
  humanAnatomyPart('organa.labium_superius', 'Labium superius oris', 'Upper lip', 'organa', 'head-craniofacial', 2,
    'soft-tissue-envelope', 'viscerocranium.maxilla', ['FMA59817'], ['FACIAL_C_LipUpper', 'FACIAL_L_LipCorner', 'FACIAL_R_LipCorner'],
    ['vermilion_lip_fullness', 'maxillary_prognathism', 'skin_eumelanin_a', 'skin_pheomelanin_undertone'], 'head', null,
    'Upper vermilion lip arch and philtrum.'),
  humanAnatomyPart('organa.labium_inferius', 'Labium inferius oris', 'Lower lip', 'organa', 'head-craniofacial', 2,
    'soft-tissue-envelope', 'viscerocranium.mandibula', ['FMA59818'], ['FACIAL_C_LipLower', 'FACIAL_L_LipCorner', 'FACIAL_R_LipCorner'],
    ['vermilion_lip_fullness', 'mental_chin_form', 'skin_eumelanin_a', 'skin_pheomelanin_undertone'], 'head', null,
    'Lower vermilion lip arch riding mandibular opening.'),
  humanAnatomyPart('organa.lingua', 'Lingua', 'Tongue', 'organa', 'head-craniofacial', 2,
    'fixed-organ', 'viscerocranium.mandibula', ['FMA54640'], ['FACIAL_C_Jaw'],
    ['facial_muscle_tone'], 'head', null, 'Oral muscular tongue for alveolar speech articulation.'),

  // Integument & Hair
  humanAnatomyPart('integumentum.cutis', 'Cutis (Epidermis et Dermis)', 'Skin envelope', 'integumentum', 'integument', 3,
    'soft-tissue-envelope', 'cingulum_inf.pelvis', ['FMA7163'], ['pelvis', 'head'],
    ['skin_eumelanin_a', 'skin_eumelanin_b', 'skin_pheomelanin_undertone', 'x_dermal_elasticity', 'endomorphy_adiposity'], 'cosmetic', null,
    'Continuous Beer-Lambert eumelanin/pheomelanin dermal envelope.'),
  humanAnatomyPart('integumentum.capilli', 'Capilli (Scalp hair)', 'Scalp hair', 'integumentum', 'integument', 3,
    'soft-tissue-envelope', 'cranium.calvaria', ['FMA53667'], ['head'],
    ['hair_eumelanin', 'hair_pheomelanin_red', 'hair_curl_kink', 'hair_caliber_density', 'canities_graying_onset', 'x_scalp_hairline'], 'cosmetic', 'crown',
    '3D strand scalp hair with 1A-4C curl/kink geometry, caliber, graying, and recession.'),
  humanAnatomyPart('integumentum.supercilium', 'Supercilia (Eyebrows)', 'Eyebrows', 'integumentum', 'integument', 3,
    'soft-tissue-envelope', 'cranium.frontale', ['FMA54237'], ['FACIAL_L_Brow', 'FACIAL_R_Brow'],
    ['hair_eumelanin', 'hair_pheomelanin_red', 'hair_caliber_density', 'canities_graying_onset', 'supraorbital_brow'], 'cosmetic', 'face',
    'Supraorbital brow arches coupled to frontalis and corrugator.'),
  humanAnatomyPart('integumentum.barba', 'Barba et Mystax (Facial hair)', 'Mustache & Beard', 'integumentum', 'integument', 3,
    'soft-tissue-envelope', 'viscerocranium.mandibula', ['FMA54241'], ['FACIAL_C_Jaw', 'FACIAL_C_LipUpper'],
    ['hair_eumelanin', 'hair_pheomelanin_red', 'hair_curl_kink', 'hair_caliber_density', 'canities_graying_onset',
      'x_androgen_receptor', 'x_facial_hair_pattern', 'y_sry_virilization'], 'cosmetic', 'face',
    'Androgen-modulated mustache, chin, and jaw/cheek terminal facial hair.'),

  // Pectoral girdle & Upper limbs
  humanAnatomyPart('thorax.clavicula_l', 'Clavicula sinistra', 'Left collarbone', 'thorax', 'pectoral-arm', 0,
    'allometric-girth', 'thorax.sternum', ['FMA13323'], ['clavicle_l'],
    ['biacromial_clavicula', 'stature_axial', 'y_sry_virilization'], 'thorax', 'torso', 'Left clavicle establishing shoulder span.'),
  humanAnatomyPart('thorax.clavicula_r', 'Clavicula dextra', 'Right collarbone', 'thorax', 'pectoral-arm', 0,
    'allometric-girth', 'thorax.sternum', ['FMA13322'], ['clavicle_r'],
    ['biacromial_clavicula', 'stature_axial', 'y_sry_virilization'], 'thorax', 'torso', 'Right clavicle establishing shoulder span.'),
  humanAnatomyPart('thorax.scapula_l', 'Scapula sinistra', 'Left shoulder blade', 'thorax', 'pectoral-arm', 0,
    'allometric-girth', 'thorax.clavicula_l', ['FMA13396'], ['clavicle_l'],
    ['biacromial_clavicula', 'thoracic_depth', 'mesomorphy_muscle'], 'thorax', 'torso', 'Left dorsal shoulder blade.'),
  humanAnatomyPart('thorax.scapula_r', 'Scapula dextra', 'Right shoulder blade', 'thorax', 'pectoral-arm', 0,
    'allometric-girth', 'thorax.clavicula_r', ['FMA13395'], ['clavicle_r'],
    ['biacromial_clavicula', 'thoracic_depth', 'mesomorphy_muscle'], 'thorax', 'torso', 'Right dorsal shoulder blade.'),
  humanAnatomyPart('membrum_sup.humerus_l', 'Humerus sinister', 'Left upper arm bone', 'membrum_sup', 'pectoral-arm', 0,
    'osteological-length', 'thorax.scapula_l', ['FMA23131'], ['upperarm_l', 'upperarm_twist_01_l', 'upperarm_twist_02_l'],
    ['stature_axial', 'limb_allometry', 'brachial_index', 'mesomorphy_muscle', 'skeletal_robusticity'], 'arm_l', 'sleeve_l', 'Left humerus.'),
  humanAnatomyPart('membrum_sup.humerus_r', 'Humerus dexter', 'Right upper arm bone', 'membrum_sup', 'pectoral-arm', 0,
    'osteological-length', 'thorax.scapula_r', ['FMA23130'], ['upperarm_r', 'upperarm_twist_01_r', 'upperarm_twist_02_r'],
    ['stature_axial', 'limb_allometry', 'brachial_index', 'mesomorphy_muscle', 'skeletal_robusticity'], 'arm_r', 'sleeve_r', 'Right humerus.'),
  humanAnatomyPart('membrum_sup.ulna_l', 'Ulna sinistra', 'Left ulna', 'membrum_sup', 'pectoral-arm', 0,
    'osteological-length', 'membrum_sup.humerus_l', ['FMA23468'], ['lowerarm_l'],
    ['stature_axial', 'brachial_index', 'skeletal_robusticity'], 'arm_l', 'sleeve_l', 'Left medial forearm hinge bone.'),
  humanAnatomyPart('membrum_sup.ulna_r', 'Ulna dextra', 'Right ulna', 'membrum_sup', 'pectoral-arm', 0,
    'osteological-length', 'membrum_sup.humerus_r', ['FMA23467'], ['lowerarm_r'],
    ['stature_axial', 'brachial_index', 'skeletal_robusticity'], 'arm_r', 'sleeve_r', 'Right medial forearm hinge bone.'),
  humanAnatomyPart('membrum_sup.radius_l', 'Radius sinister', 'Left radius', 'membrum_sup', 'pectoral-arm', 0,
    'osteological-length', 'membrum_sup.ulna_l', ['FMA23465'], ['lowerarm_twist_02_l', 'lowerarm_twist_01_l'],
    ['stature_axial', 'brachial_index', 'skeletal_robusticity', 'mesomorphy_muscle'], 'arm_l', 'sleeve_l', 'Left lateral pronating forearm bone.'),
  humanAnatomyPart('membrum_sup.radius_r', 'Radius dexter', 'Right radius', 'membrum_sup', 'pectoral-arm', 0,
    'osteological-length', 'membrum_sup.ulna_r', ['FMA23464'], ['lowerarm_twist_02_r', 'lowerarm_twist_01_r'],
    ['stature_axial', 'brachial_index', 'skeletal_robusticity', 'mesomorphy_muscle'], 'arm_r', 'sleeve_r', 'Right lateral pronating forearm bone.'),
  humanAnatomyPart('membrum_sup.manus_l', 'Manus sinistra', 'Left hand', 'membrum_sup', 'pectoral-arm', 0,
    'osteological-length', 'membrum_sup.radius_l', ['FMA79182', 'FMA9714'],
    ['hand_l', 'index_metacarpal_l', 'index_01_l', 'index_02_l', 'index_03_l',
      'middle_metacarpal_l', 'middle_01_l', 'middle_02_l', 'middle_03_l',
      'pinky_metacarpal_l', 'pinky_01_l', 'pinky_02_l', 'pinky_03_l',
      'ring_metacarpal_l', 'ring_01_l', 'ring_02_l', 'ring_03_l', 'thumb_01_l', 'thumb_02_l', 'thumb_03_l'],
    ['acral_proportion', 'skeletal_robusticity'], 'arm_l', null, 'Left wrist, metacarpals, and five phalangeal digits.'),
  humanAnatomyPart('membrum_sup.manus_r', 'Manus dextra', 'Right hand', 'membrum_sup', 'pectoral-arm', 0,
    'osteological-length', 'membrum_sup.radius_r', ['FMA79181', 'FMA9713'],
    ['hand_r', 'index_metacarpal_r', 'index_01_r', 'index_02_r', 'index_03_r',
      'middle_metacarpal_r', 'middle_01_r', 'middle_02_r', 'middle_03_r',
      'pinky_metacarpal_r', 'pinky_01_r', 'pinky_02_r', 'pinky_03_r',
      'ring_metacarpal_r', 'ring_01_r', 'ring_02_r', 'ring_03_r', 'thumb_01_r', 'thumb_02_r', 'thumb_03_r'],
    ['acral_proportion', 'skeletal_robusticity'], 'arm_r', null, 'Right wrist, metacarpals, and five phalangeal digits.'),

  // Lower limbs
  humanAnatomyPart('membrum_inf.femur_l', 'Femur sinistrum', 'Left thigh bone', 'membrum_inf', 'pelvic-leg', 0,
    'osteological-length', 'cingulum_inf.pelvis', ['FMA24475'], ['thigh_l', 'thigh_twist_01_l', 'thigh_twist_02_l'],
    ['stature_axial', 'limb_allometry', 'crural_index', 'mesomorphy_muscle', 'gynoid_android_fat'], 'leg_l', 'leg_l', 'Left femur.'),
  humanAnatomyPart('membrum_inf.femur_r', 'Femur dextrum', 'Right thigh bone', 'membrum_inf', 'pelvic-leg', 0,
    'osteological-length', 'cingulum_inf.pelvis', ['FMA24474'], ['thigh_r', 'thigh_twist_01_r', 'thigh_twist_02_r'],
    ['stature_axial', 'limb_allometry', 'crural_index', 'mesomorphy_muscle', 'gynoid_android_fat'], 'leg_r', 'leg_r', 'Right femur.'),
  humanAnatomyPart('membrum_inf.patella_l', 'Patella sinistra', 'Left kneecap', 'membrum_inf', 'pelvic-leg', 0,
    'fixed-organ', 'membrum_inf.femur_l', ['FMA24487'], ['calf_l'],
    ['skeletal_robusticity'], 'leg_l', 'leg_l', 'Left sesamoid kneecap.'),
  humanAnatomyPart('membrum_inf.patella_r', 'Patella dextra', 'Right kneecap', 'membrum_inf', 'pelvic-leg', 0,
    'fixed-organ', 'membrum_inf.femur_r', ['FMA24486'], ['calf_r'],
    ['skeletal_robusticity'], 'leg_r', 'leg_r', 'Right sesamoid kneecap.'),
  humanAnatomyPart('membrum_inf.tibia_l', 'Tibia sinistra', 'Left shinbone', 'membrum_inf', 'pelvic-leg', 0,
    'osteological-length', 'membrum_inf.femur_l', ['FMA24478'], ['calf_l', 'calf_twist_01_l', 'calf_twist_02_l'],
    ['stature_axial', 'limb_allometry', 'crural_index', 'skeletal_robusticity', 'mesomorphy_muscle'], 'leg_l', 'leg_l', 'Left tibia.'),
  humanAnatomyPart('membrum_inf.tibia_r', 'Tibia dextra', 'Right shinbone', 'membrum_inf', 'pelvic-leg', 0,
    'osteological-length', 'membrum_inf.femur_r', ['FMA24477'], ['calf_r', 'calf_twist_01_r', 'calf_twist_02_r'],
    ['stature_axial', 'limb_allometry', 'crural_index', 'skeletal_robusticity', 'mesomorphy_muscle'], 'leg_r', 'leg_r', 'Right tibia.'),
  humanAnatomyPart('membrum_inf.fibula_l', 'Fibula sinistra', 'Left fibula', 'membrum_inf', 'pelvic-leg', 0,
    'osteological-length', 'membrum_inf.tibia_l', ['FMA24481'], ['calf_l'],
    ['stature_axial', 'crural_index', 'skeletal_robusticity'], 'leg_l', 'leg_l', 'Left lateral lower-leg splint.'),
  humanAnatomyPart('membrum_inf.fibula_r', 'Fibula dextra', 'Right fibula', 'membrum_inf', 'pelvic-leg', 0,
    'osteological-length', 'membrum_inf.tibia_r', ['FMA24480'], ['calf_r'],
    ['stature_axial', 'crural_index', 'skeletal_robusticity'], 'leg_r', 'leg_r', 'Right lateral lower-leg splint.'),
  humanAnatomyPart('membrum_inf.pes_l', 'Pes sinister', 'Left foot', 'membrum_inf', 'pelvic-leg', 0,
    'osteological-length', 'membrum_inf.tibia_l', ['FMA11344'], ['foot_l', 'ball_l'],
    ['acral_proportion', 'skeletal_robusticity'], 'leg_l', 'foot', 'Left tarsus, metatarsus, and phalanges.'),
  humanAnatomyPart('membrum_inf.pes_r', 'Pes dexter', 'Right foot', 'membrum_inf', 'pelvic-leg', 0,
    'osteological-length', 'membrum_inf.tibia_r', ['FMA11343'], ['foot_r', 'ball_r'],
    ['acral_proportion', 'skeletal_robusticity'], 'leg_r', 'foot', 'Right tarsus, metatarsus, and phalanges.'),

  // Detailed FACS-mapped facial musculature
  humanAnatomyPart('musculi.frontalis', 'Musculus occipitofrontalis (Venter frontalis)', 'Frontalis brow elevator', 'musculi', 'facial-musculature', 1,
    'soft-tissue-envelope', 'cranium.frontale', ['FMA46758'], ['FACIAL_L_Brow', 'FACIAL_R_Brow'],
    ['facial_muscle_tone', 'frontal_bossing', 'x_dermal_elasticity'], 'head', null, 'AU1/AU2 inner & outer brow elevator.'),
  humanAnatomyPart('musculi.corrugator_supercilii', 'Musculus corrugator supercilii', 'Brow furrow knitter', 'musculi', 'facial-musculature', 1,
    'soft-tissue-envelope', 'cranium.frontale', ['FMA46794', 'FMA46795'], ['FACIAL_L_Brow', 'FACIAL_R_Brow'],
    ['facial_muscle_tone', 'supraorbital_brow', 'x_dermal_elasticity'], 'head', null, 'AU4 medial brow knitter.'),
  humanAnatomyPart('musculi.procerus', 'Musculus procerus', 'Glabella depressor', 'musculi', 'facial-musculature', 1,
    'soft-tissue-envelope', 'viscerocranium.nasale', ['FMA46770'], ['FACIAL_L_Brow', 'FACIAL_R_Brow'],
    ['facial_muscle_tone', 'nasal_bridge_height'], 'head', null, 'AU4/AU9 transverse nasal-root crease.'),
  humanAnatomyPart('musculi.orbicularis_oculi', 'Musculus orbicularis oculi', 'Periorbital blink & Duchenne squint ring', 'musculi', 'facial-musculature', 1,
    'soft-tissue-envelope', 'cranium.calvaria', ['FMA46779', 'FMA46780'],
    ['FACIAL_L_EyelidUpper', 'FACIAL_L_EyelidLower', 'FACIAL_R_EyelidUpper', 'FACIAL_R_EyelidLower'],
    ['facial_muscle_tone', 'palpebral_aperture', 'canthal_tilt_epicanthus', 'x_dermal_elasticity'], 'head', null,
    'AU6 crow\'s-feet squint, AU7 lid tightener, AU43/45 blink.'),
  humanAnatomyPart('musculi.levator_labii', 'Musculus levator labii superioris alaeque nasi', 'Upper-lip & nostril elevator', 'musculi', 'facial-musculature', 1,
    'soft-tissue-envelope', 'viscerocranium.maxilla', ['FMA46805', 'FMA46806'], ['FACIAL_C_LipUpper'],
    ['facial_muscle_tone', 'nasal_alae_width', 'maxillary_prognathism'], 'head', null, 'AU9/AU10/AU38 nostril flare & nasolabial lift.'),
  humanAnatomyPart('musculi.zygomaticus_major', 'Musculus zygomaticus major et minor', 'Duchenne smile cheek elevator', 'musculi', 'facial-musculature', 1,
    'soft-tissue-envelope', 'viscerocranium.zygoma_l', ['FMA46810', 'FMA46811', 'FMA46813', 'FMA46814'], ['FACIAL_L_LipCorner', 'FACIAL_R_LipCorner'],
    ['facial_muscle_tone', 'zygomatic_prominence', 'buccinator_malar_fat'], 'head', null, 'AU12 oblique commissure pull & malar cheek bulge.'),
  humanAnatomyPart('musculi.orbicularis_oris', 'Musculus orbicularis oris', 'Perioral lip sphincter', 'musculi', 'facial-musculature', 1,
    'soft-tissue-envelope', 'viscerocranium.maxilla', ['FMA46841'], ['FACIAL_C_LipUpper', 'FACIAL_C_LipLower', 'FACIAL_L_LipCorner', 'FACIAL_R_LipCorner'],
    ['facial_muscle_tone', 'vermilion_lip_fullness'], 'head', null, 'AU18/22/23/24 six-sector lip rounding, sealing, and speech arch.'),
  humanAnatomyPart('musculi.depressor_anguli_oris', 'Musculus depressor anguli oris et Risorius', 'Frown & lateral stretcher', 'musculi', 'facial-musculature', 1,
    'soft-tissue-envelope', 'viscerocranium.mandibula', ['FMA46828', 'FMA46829', 'FMA46838', 'FMA46839'], ['FACIAL_L_LipCorner', 'FACIAL_R_LipCorner'],
    ['facial_muscle_tone', 'mandibular_breadth'], 'head', null, 'AU15 genuine frown pull and AU20 lateral stretch.'),
  humanAnatomyPart('musculi.mentalis', 'Musculus mentalis', 'Chin boss elevator', 'musculi', 'facial-musculature', 1,
    'soft-tissue-envelope', 'viscerocranium.mandibula', ['FMA46825'], ['FACIAL_C_Jaw', 'FACIAL_C_LipLower'],
    ['facial_muscle_tone', 'mental_chin_form'], 'head', null, 'AU17 chin compression and pout.'),
  humanAnatomyPart('musculi.buccinator', 'Musculus buccinator', 'Cheek compressor', 'musculi', 'facial-musculature', 1,
    'soft-tissue-envelope', 'viscerocranium.maxilla', ['FMA46834', 'FMA46835'], ['FACIAL_L_LipCorner', 'FACIAL_R_LipCorner'],
    ['facial_muscle_tone', 'buccinator_malar_fat'], 'head', null, 'AU14 cheek wall compression.'),
  humanAnatomyPart('musculi.masseter', 'Musculus masseter', 'Jaw clench masticator', 'musculi', 'facial-musculature', 1,
    'soft-tissue-envelope', 'viscerocranium.mandibula', ['FMA48996', 'FMA48997'], ['FACIAL_C_Jaw'],
    ['facial_muscle_tone', 'mandibular_breadth', 'mesomorphy_muscle'], 'head', null, 'AU31 jaw ramus clench & battle grit bulge.'),
];

export const HUMAN_ANATOMY_MANIFEST = Object.freeze(
  Object.fromEntries(HUMAN_ANATOMY_ENTRIES.map((p) => [p.id, p])),
);

// Primary anatomical part mapped to each of the 93 Waterworld CREW_JOINT_NAMES (preferring layer 0 osteology / fixed organs).
export const CREW_JOINT_TO_ANATOMY = Object.freeze(
  Object.fromEntries(
    CREW_JOINT_NAMES.map((jointName) => {
      const candidates = HUMAN_ANATOMY_ENTRIES.filter((p) => p.crewJointNames.includes(jointName));
      candidates.sort((a, b) => a.layer - b.layer);
      return [jointName, candidates[0]?.id ?? 'cingulum_inf.pelvis'];
    }),
  ),
);

export function classifyHumanPartAnatomy(jointOrPartId) {
  if (!jointOrPartId) return HUMAN_ANATOMY_MANIFEST['cingulum_inf.pelvis'];
  if (HUMAN_ANATOMY_MANIFEST[jointOrPartId]) return HUMAN_ANATOMY_MANIFEST[jointOrPartId];
  const mapped = CREW_JOINT_TO_ANATOMY[jointOrPartId];
  return HUMAN_ANATOMY_MANIFEST[mapped] ?? HUMAN_ANATOMY_MANIFEST['cingulum_inf.pelvis'];
}
