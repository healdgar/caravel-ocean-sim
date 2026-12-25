// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// 48-Locus Diploid Human Biometrics Genome, Autosomal + Allosomal (XX/XY) Meiosis,
// Regional Allele Frequency Pools, Pedigree Inheritance Resolver, and 64-byte GPU Packer.
// Bit-exact mirror of forestmodeler/gardenplans/human_genome.py (genome-vs-algorithm discipline:
// population diversity lives strictly in allele-frequency priors; phenotype evaluation never reads ancestry labels).

export const HUMAN_GENOME_SCHEMA_VERSION = 1;
export const HUMAN_GENOME_NUM_LOCI = 48;
export const HUMAN_GENOME_WORDS = 16;      // 16 u32 = 64 bytes per person (12 allele words + 4 header/lineage)
export const HUMAN_PHENOTYPE_VEC4S = 16;   // 16 vec4f = 64 floats = 256 bytes in GPU pose tail
export const HUMAN_PHENOTYPE_FLOATS = HUMAN_PHENOTYPE_VEC4S * 4;

export const LOCUS_MODE = Object.freeze({
  ADDITIVE: 0,
  PARTIAL_DOMINANT: 1,
  DOMINANT_HIGH: 2,
  RECESSIVE_HIGH: 3,
  X_LINKED: 4,
  Y_LINKED: 5,
});

export const REF_ADULT_HEIGHT_MALE_M = 1.71;
export const REF_ADULT_HEIGHT_FEMALE_M = 1.60;

// Exact 48-locus diploid table matching forestmodeler/gardenplans/human_genome.py index-for-index.
export const HUMAN_GENOME_LOCI = Object.freeze([
  // I. Skeletal stature & appendicular osteology (0..9)
  [0, 'stature_axial', 'HMGA2/GDF5', 'Chr12', 66.0, LOCUS_MODE.ADDITIVE],
  [1, 'limb_allometry', 'ACAN/FGFR3', 'Chr15', 89.0, LOCUS_MODE.ADDITIVE],
  [2, 'brachial_index', 'TBX5', 'Chr12', 114.0, LOCUS_MODE.ADDITIVE],
  [3, 'crural_index', 'PITX1', 'Chr5', 134.0, LOCUS_MODE.ADDITIVE],
  [4, 'biacromial_clavicula', 'RUNX2', 'Chr6', 45.0, LOCUS_MODE.ADDITIVE],
  [5, 'thoracic_depth', 'SOX9', 'Chr17', 70.0, LOCUS_MODE.ADDITIVE],
  [6, 'biiliac_pelvis', 'HOXA11', 'Chr7', 27.0, LOCUS_MODE.ADDITIVE],
  [7, 'skeletal_robusticity', 'LRP5', 'Chr11', 68.0, LOCUS_MODE.ADDITIVE],
  [8, 'cervical_length', 'HOXC8', 'Chr12', 54.0, LOCUS_MODE.ADDITIVE],
  [9, 'acral_proportion', 'HOXD13', 'Chr2', 176.0, LOCUS_MODE.ADDITIVE],
  // II. Somatotype, musculature & subcutaneous tissue (10..13)
  [10, 'mesomorphy_muscle', 'MSTN/ACTN3', 'Chr2', 190.0, LOCUS_MODE.PARTIAL_DOMINANT],
  [11, 'endomorphy_adiposity', 'FTO/MC4R', 'Chr16', 53.0, LOCUS_MODE.ADDITIVE],
  [12, 'gynoid_android_fat', 'RSPO3', 'Chr6', 127.0, LOCUS_MODE.ADDITIVE],
  [13, 'buccinator_malar_fat', 'PPARG', 'Chr3', 12.0, LOCUS_MODE.ADDITIVE],
  // III. Craniofacial osteology & landmarks (14..29)
  [14, 'cephalic_index', 'PAX3/MSX1', 'Chr4', 5.0, LOCUS_MODE.ADDITIVE],
  [15, 'facial_height_index', 'PRDM16', 'Chr1', 3.0, LOCUS_MODE.ADDITIVE],
  [16, 'frontal_bossing', 'SOX9_CRAN', 'Chr17', 72.0, LOCUS_MODE.ADDITIVE],
  [17, 'supraorbital_brow', 'SUPT3H', 'Chr6', 44.5, LOCUS_MODE.ADDITIVE],
  [18, 'interocular_spacing', 'PAX3_ORB', 'Chr2', 223.0, LOCUS_MODE.ADDITIVE],
  [19, 'palpebral_aperture', 'TBX15', 'Chr1', 119.0, LOCUS_MODE.ADDITIVE],
  [20, 'canthal_tilt_epicanthus', 'EDAR_ORB', 'Chr2', 109.0, LOCUS_MODE.PARTIAL_DOMINANT],
  [21, 'nasal_bridge_height', 'PAX3_NAS', 'Chr2', 223.5, LOCUS_MODE.PARTIAL_DOMINANT],
  [22, 'nasal_dorsum_profile', 'DCHS2', 'Chr4', 155.0, LOCUS_MODE.ADDITIVE],
  [23, 'nasal_tip_projection', 'GLI3', 'Chr7', 42.0, LOCUS_MODE.ADDITIVE],
  [24, 'nasal_alae_width', 'RUNX2_NAS', 'Chr6', 45.4, LOCUS_MODE.ADDITIVE],
  [25, 'zygomatic_prominence', 'TWIST1', 'Chr7', 19.0, LOCUS_MODE.ADDITIVE],
  [26, 'maxillary_prognathism', 'ALX3', 'Chr1', 110.0, LOCUS_MODE.ADDITIVE],
  [27, 'mandibular_breadth', 'EDN1', 'Chr6', 12.0, LOCUS_MODE.ADDITIVE],
  [28, 'mental_chin_form', 'DLX5', 'Chr7', 96.0, LOCUS_MODE.ADDITIVE],
  [29, 'vermilion_lip_fullness', 'BMP4', 'Chr14', 54.0, LOCUS_MODE.ADDITIVE],
  // IV. Auricula & facial musculature geometry (30..31)
  [30, 'auricula_form', 'EDAR_AUR', 'Chr2', 109.2, LOCUS_MODE.ADDITIVE],
  [31, 'facial_muscle_tone', 'MYH_FAC', 'Chr17', 10.5, LOCUS_MODE.ADDITIVE],
  // V. Pigmentation: skin, iris, and hair (32..38)
  [32, 'skin_eumelanin_a', 'SLC24A5', 'Chr15', 48.0, LOCUS_MODE.PARTIAL_DOMINANT],
  [33, 'skin_eumelanin_b', 'SLC45A2/MFSD12', 'Chr5', 33.9, LOCUS_MODE.ADDITIVE],
  [34, 'skin_pheomelanin_undertone', 'MC1R/ASIP', 'Chr16', 89.9, LOCUS_MODE.ADDITIVE],
  [35, 'iris_eumelanin', 'HERC2/OCA2', 'Chr15', 28.3, LOCUS_MODE.DOMINANT_HIGH],
  [36, 'iris_pheomelanin_ring', 'TYRP1/SLC24A4', 'Chr9', 12.7, LOCUS_MODE.ADDITIVE],
  [37, 'hair_eumelanin', 'KITLG/TYR', 'Chr12', 88.9, LOCUS_MODE.PARTIAL_DOMINANT],
  [38, 'hair_pheomelanin_red', 'MC1R_HAIR', 'Chr16', 90.0, LOCUS_MODE.RECESSIVE_HIGH],
  // VI. Hair morphology, curl/kink, graying & eyebrows (39..41)
  [39, 'hair_curl_kink', 'TCHH/KRT71/PRSS53', 'Chr1', 152.0, LOCUS_MODE.ADDITIVE],
  [40, 'hair_caliber_density', 'EDAR/FOXL2', 'Chr2', 109.5, LOCUS_MODE.ADDITIVE],
  [41, 'canities_graying_onset', 'IRF4', 'Chr6', 0.4, LOCUS_MODE.ADDITIVE],
  // VII. Sex-chromosome (allosomal X & Y) loci (42..47)
  [42, 'x_androgen_receptor', 'AR', 'ChrX', 66.8, LOCUS_MODE.X_LINKED],
  [43, 'x_facial_hair_pattern', 'AR_BARBA', 'ChrX', 72.0, LOCUS_MODE.X_LINKED],
  [44, 'x_scalp_hairline', 'AR_EDA2R', 'ChrX', 65.8, LOCUS_MODE.X_LINKED],
  [45, 'x_dermal_elasticity', 'COL4A5_MOD', 'ChrX', 108.0, LOCUS_MODE.X_LINKED],
  [46, 'y_sry_virilization', 'SRY/AMELY', 'ChrY', 2.6, LOCUS_MODE.Y_LINKED],
  [47, 'y_shox_stature_mod', 'SHOX_Y', 'ChrY', 0.6, LOCUS_MODE.Y_LINKED],
].map(([index, name, geneSymbol, chromosome, cmPos, mode]) => Object.freeze({
  index, name, geneSymbol, chromosome, cmPos, mode,
})));

export const HUMAN_LOCUS_INDEX = Object.freeze(
  Object.fromEntries(HUMAN_GENOME_LOCI.map((l) => [l.name, l.index])),
);

const HUMAN_CHROMOSOME_LINKAGE = (() => {
  const groups = new Map();
  for (const spec of HUMAN_GENOME_LOCI) {
    let arr = groups.get(spec.chromosome);
    if (!arr) groups.set(spec.chromosome, (arr = []));
    arr.push(spec);
  }
  const out = [];
  for (const [chrom, specs] of groups) {
    specs.sort((a, b) => a.cmPos - b.cmPos || a.index - b.index);
    out.push([chrom, Object.freeze(specs)]);
  }
  return Object.freeze(out);
})();

// Founding population allele-frequency tables (data only — never branched on in expressHumanPhenotype or GPU shaders).
export const ANCESTRY_ALLELE_POOLS = Object.freeze({
  iberian_atlantic: Object.freeze({
    stature_axial: [7.4, 2.4], limb_allometry: [7.2, 2.1],
    biacromial_clavicula: [7.7, 2.1], thoracic_depth: [7.6, 2.1],
    cephalic_index: [7.0, 2.2], supraorbital_brow: [8.0, 2.2],
    interocular_spacing: [7.4, 2.0], canthal_tilt_epicanthus: [3.2, 1.8],
    nasal_bridge_height: [9.2, 2.1], nasal_dorsum_profile: [8.8, 2.5],
    nasal_tip_projection: [8.5, 2.1], nasal_alae_width: [6.2, 2.0],
    zygomatic_prominence: [7.4, 2.1], maxillary_prognathism: [6.2, 1.9],
    mandibular_breadth: [7.8, 2.2], mental_chin_form: [8.2, 2.2],
    vermilion_lip_fullness: [6.6, 2.1],
    skin_eumelanin_a: [4.6, 1.9], skin_eumelanin_b: [4.8, 1.9],
    skin_pheomelanin_undertone: [7.8, 2.3],
    iris_eumelanin: [10.5, 3.4], iris_pheomelanin_ring: [7.4, 2.6],
    hair_eumelanin: [11.6, 2.7], hair_pheomelanin_red: [4.2, 3.2],
    hair_curl_kink: [4.6, 2.6], hair_caliber_density: [8.0, 2.2],
    canities_graying_onset: [7.2, 2.4],
    x_androgen_receptor: [9.2, 2.5], x_facial_hair_pattern: [9.8, 2.6],
    x_scalp_hairline: [7.6, 2.7],
  }),
  northern_european: Object.freeze({
    stature_axial: [8.6, 2.4], limb_allometry: [7.6, 2.1],
    biacromial_clavicula: [8.2, 2.1], thoracic_depth: [8.1, 2.1],
    cephalic_index: [7.4, 2.3], supraorbital_brow: [8.3, 2.2],
    canthal_tilt_epicanthus: [2.6, 1.6],
    nasal_bridge_height: [9.5, 2.0], nasal_dorsum_profile: [7.8, 2.3],
    nasal_tip_projection: [8.7, 2.0], nasal_alae_width: [5.5, 1.9],
    zygomatic_prominence: [7.0, 2.1], maxillary_prognathism: [5.8, 1.8],
    mandibular_breadth: [8.1, 2.2], mental_chin_form: [8.6, 2.1],
    vermilion_lip_fullness: [5.8, 2.0],
    skin_eumelanin_a: [2.6, 1.6], skin_eumelanin_b: [2.8, 1.6],
    skin_pheomelanin_undertone: [9.2, 2.6],
    iris_eumelanin: [5.8, 4.0], iris_pheomelanin_ring: [6.4, 3.1],
    hair_eumelanin: [7.4, 3.6], hair_pheomelanin_red: [6.4, 4.0],
    hair_curl_kink: [3.8, 2.4], hair_caliber_density: [7.2, 2.2],
    canities_graying_onset: [6.6, 2.5],
    x_androgen_receptor: [8.8, 2.5], x_facial_hair_pattern: [9.2, 2.6],
    x_scalp_hairline: [8.0, 2.8],
  }),
  west_central_african: Object.freeze({
    stature_axial: [8.2, 2.5], limb_allometry: [9.2, 2.2],
    brachial_index: [8.8, 2.0], crural_index: [9.0, 2.0],
    biacromial_clavicula: [8.4, 2.2], biiliac_pelvis: [6.8, 2.1],
    skeletal_robusticity: [8.6, 2.1], mesomorphy_muscle: [8.8, 2.2],
    cephalic_index: [6.4, 2.2], supraorbital_brow: [7.4, 2.1],
    interocular_spacing: [8.6, 2.1], palpebral_aperture: [8.4, 2.0],
    canthal_tilt_epicanthus: [3.5, 1.9],
    nasal_bridge_height: [5.2, 2.0], nasal_dorsum_profile: [6.0, 2.1],
    nasal_tip_projection: [6.4, 2.0], nasal_alae_width: [11.4, 2.1],
    zygomatic_prominence: [9.0, 2.1], maxillary_prognathism: [9.8, 2.1],
    mandibular_breadth: [8.2, 2.2], mental_chin_form: [7.2, 2.1],
    vermilion_lip_fullness: [11.4, 2.1],
    skin_eumelanin_a: [13.4, 1.5], skin_eumelanin_b: [13.2, 1.7],
    skin_pheomelanin_undertone: [6.4, 2.2],
    iris_eumelanin: [13.8, 1.4], iris_pheomelanin_ring: [6.8, 2.1],
    hair_eumelanin: [14.2, 1.1], hair_pheomelanin_red: [1.2, 1.2],
    hair_curl_kink: [13.5, 1.4], hair_caliber_density: [8.4, 2.0],
    canities_graying_onset: [9.4, 2.3],
    x_androgen_receptor: [8.4, 2.4], x_facial_hair_pattern: [7.6, 2.7],
    x_scalp_hairline: [5.8, 2.5],
  }),
  algonquian_woodland: Object.freeze({
    stature_axial: [8.1, 2.3], limb_allometry: [7.8, 2.0],
    biacromial_clavicula: [8.3, 2.0], thoracic_depth: [8.4, 2.0],
    cephalic_index: [8.2, 2.1], supraorbital_brow: [8.2, 2.1],
    interocular_spacing: [8.0, 2.0], canthal_tilt_epicanthus: [8.6, 2.4],
    nasal_bridge_height: [8.4, 2.0], nasal_dorsum_profile: [9.4, 2.2],
    nasal_tip_projection: [8.2, 2.0], nasal_alae_width: [8.2, 2.0],
    zygomatic_prominence: [10.6, 2.0], maxillary_prognathism: [7.8, 1.9],
    mandibular_breadth: [8.8, 2.1], mental_chin_form: [8.0, 2.0],
    vermilion_lip_fullness: [8.4, 2.0],
    skin_eumelanin_a: [8.4, 1.8], skin_eumelanin_b: [8.2, 1.8],
    skin_pheomelanin_undertone: [10.4, 2.0],
    iris_eumelanin: [13.4, 1.5], iris_pheomelanin_ring: [6.6, 2.0],
    hair_eumelanin: [14.0, 1.2], hair_pheomelanin_red: [1.4, 1.3],
    hair_curl_kink: [1.5, 1.3], hair_caliber_density: [12.4, 1.7],
    canities_graying_onset: [9.6, 2.2],
    x_androgen_receptor: [5.4, 2.2], x_facial_hair_pattern: [3.2, 2.0],
    x_scalp_hairline: [3.2, 2.0],
  }),
  caribbean_taino: Object.freeze({
    stature_axial: [6.8, 2.2], limb_allometry: [7.4, 2.0],
    biacromial_clavicula: [7.8, 2.0], thoracic_depth: [8.2, 2.0],
    cephalic_index: [8.6, 2.1], canthal_tilt_epicanthus: [9.2, 2.4],
    nasal_bridge_height: [7.4, 2.0], nasal_dorsum_profile: [8.0, 2.1],
    nasal_alae_width: [8.8, 2.0], zygomatic_prominence: [10.8, 2.0],
    maxillary_prognathism: [8.2, 1.9], mandibular_breadth: [8.5, 2.0],
    vermilion_lip_fullness: [8.8, 2.0],
    skin_eumelanin_a: [8.8, 1.8], skin_eumelanin_b: [8.6, 1.8],
    skin_pheomelanin_undertone: [10.2, 2.0],
    iris_eumelanin: [13.6, 1.4], hair_eumelanin: [14.2, 1.1],
    hair_pheomelanin_red: [1.2, 1.2], hair_curl_kink: [1.8, 1.5],
    hair_caliber_density: [12.2, 1.8], canities_graying_onset: [9.5, 2.2],
    x_androgen_receptor: [5.2, 2.2], x_facial_hair_pattern: [3.0, 1.9],
    x_scalp_hairline: [3.0, 1.9],
  }),
  mesoamerican_maya: Object.freeze({
    stature_axial: [6.0, 2.1], limb_allometry: [6.8, 2.0],
    thoracic_depth: [8.6, 2.0], cephalic_index: [9.2, 2.1],
    canthal_tilt_epicanthus: [9.8, 2.3],
    nasal_bridge_height: [8.0, 2.0], nasal_dorsum_profile: [10.0, 2.1],
    nasal_alae_width: [8.6, 2.0], zygomatic_prominence: [11.0, 2.0],
    mandibular_breadth: [8.4, 2.0], vermilion_lip_fullness: [8.6, 2.0],
    skin_eumelanin_a: [8.6, 1.7], skin_eumelanin_b: [8.5, 1.7],
    skin_pheomelanin_undertone: [10.0, 2.0],
    iris_eumelanin: [13.8, 1.3], hair_eumelanin: [14.2, 1.1],
    hair_pheomelanin_red: [1.1, 1.1], hair_curl_kink: [1.4, 1.2],
    hair_caliber_density: [12.6, 1.7], canities_graying_onset: [9.8, 2.1],
    x_androgen_receptor: [5.0, 2.1], x_facial_hair_pattern: [2.8, 1.8],
    x_scalp_hairline: [2.8, 1.8],
  }),
  andean_quechua: Object.freeze({
    stature_axial: [6.2, 2.1], limb_allometry: [6.5, 2.0],
    thoracic_depth: [9.8, 2.0], biacromial_clavicula: [8.0, 2.0],
    cephalic_index: [8.8, 2.1], canthal_tilt_epicanthus: [9.4, 2.3],
    nasal_bridge_height: [8.6, 2.0], nasal_dorsum_profile: [9.8, 2.1],
    nasal_alae_width: [8.0, 2.0], zygomatic_prominence: [11.2, 2.0],
    mandibular_breadth: [8.6, 2.0], vermilion_lip_fullness: [8.2, 2.0],
    skin_eumelanin_a: [8.5, 1.7], skin_eumelanin_b: [8.3, 1.7],
    skin_pheomelanin_undertone: [10.6, 2.0],
    iris_eumelanin: [13.8, 1.3], hair_eumelanin: [14.2, 1.1],
    hair_pheomelanin_red: [1.1, 1.1], hair_curl_kink: [1.3, 1.2],
    hair_caliber_density: [12.6, 1.6], canities_graying_onset: [9.8, 2.1],
    x_androgen_receptor: [5.0, 2.1], x_facial_hair_pattern: [2.8, 1.8],
    x_scalp_hairline: [2.8, 1.8],
  }),
  mediterranean_levantine: Object.freeze({
    stature_axial: [7.6, 2.3], limb_allometry: [7.4, 2.1],
    biacromial_clavicula: [7.9, 2.1], thoracic_depth: [7.8, 2.1],
    cephalic_index: [7.2, 2.2], supraorbital_brow: [8.4, 2.1],
    interocular_spacing: [7.4, 2.0], canthal_tilt_epicanthus: [3.6, 1.8],
    nasal_bridge_height: [9.8, 2.0], nasal_dorsum_profile: [9.6, 2.3],
    nasal_tip_projection: [8.9, 2.0], nasal_alae_width: [6.8, 2.0],
    zygomatic_prominence: [7.6, 2.0], maxillary_prognathism: [6.4, 1.9],
    mandibular_breadth: [8.0, 2.1], mental_chin_form: [8.2, 2.1],
    vermilion_lip_fullness: [7.4, 2.0],
    skin_eumelanin_a: [6.6, 1.9], skin_eumelanin_b: [6.8, 1.9],
    skin_pheomelanin_undertone: [8.2, 2.2],
    iris_eumelanin: [12.8, 2.1], iris_pheomelanin_ring: [7.0, 2.3],
    hair_eumelanin: [13.4, 1.7], hair_pheomelanin_red: [2.4, 2.2],
    hair_curl_kink: [6.2, 2.6], hair_caliber_density: [9.2, 2.0],
    canities_graying_onset: [7.6, 2.3],
    x_androgen_receptor: [9.8, 2.3], x_facial_hair_pattern: [10.8, 2.3],
    x_scalp_hairline: [7.8, 2.6],
  }),
  nile_egyptian: Object.freeze({
    stature_axial: [7.4, 2.2], limb_allometry: [8.2, 2.0],
    brachial_index: [8.2, 1.9], crural_index: [8.4, 1.9],
    biacromial_clavicula: [8.1, 2.0], thoracic_depth: [7.9, 2.0],
    mesomorphy_muscle: [8.5, 2.0],
    cephalic_index: [6.8, 2.1], supraorbital_brow: [8.1, 2.0],
    interocular_spacing: [7.8, 1.9], palpebral_aperture: [8.5, 1.9],
    canthal_tilt_epicanthus: [3.8, 1.8],
    nasal_bridge_height: [9.2, 1.9], nasal_dorsum_profile: [9.0, 2.1],
    nasal_tip_projection: [8.4, 1.9], nasal_alae_width: [7.8, 2.0],
    zygomatic_prominence: [8.6, 2.0], maxillary_prognathism: [7.4, 1.9],
    mandibular_breadth: [8.0, 2.0], mental_chin_form: [8.1, 2.0],
    vermilion_lip_fullness: [8.6, 1.9],
    skin_eumelanin_a: [9.2, 1.6], skin_eumelanin_b: [9.0, 1.6],
    skin_pheomelanin_undertone: [9.6, 1.9],
    iris_eumelanin: [13.9, 1.2], iris_pheomelanin_ring: [6.6, 2.0],
    hair_eumelanin: [14.3, 0.9], hair_pheomelanin_red: [1.0, 0.9],
    hair_curl_kink: [5.4, 2.4], hair_caliber_density: [11.6, 1.8],
    canities_graying_onset: [8.8, 2.2],
    x_androgen_receptor: [8.4, 2.2], x_facial_hair_pattern: [6.6, 2.2],
    x_scalp_hairline: [3.4, 2.0],
  }),
  south_asian_monsoon: Object.freeze({
    stature_axial: [6.9, 2.3], limb_allometry: [8.0, 2.1],
    biacromial_clavicula: [7.4, 2.1], thoracic_depth: [7.4, 2.0],
    cephalic_index: [6.8, 2.2], supraorbital_brow: [7.8, 2.1],
    interocular_spacing: [7.8, 2.0], palpebral_aperture: [8.8, 2.0],
    canthal_tilt_epicanthus: [3.8, 1.9],
    nasal_bridge_height: [8.4, 2.0], nasal_dorsum_profile: [8.4, 2.2],
    nasal_tip_projection: [8.0, 2.0], nasal_alae_width: [8.4, 2.0],
    zygomatic_prominence: [8.0, 2.0], maxillary_prognathism: [7.4, 1.9],
    mandibular_breadth: [7.5, 2.1], mental_chin_form: [7.6, 2.0],
    vermilion_lip_fullness: [8.6, 2.0],
    skin_eumelanin_a: [10.0, 2.0], skin_eumelanin_b: [9.8, 2.0],
    skin_pheomelanin_undertone: [8.6, 2.1],
    iris_eumelanin: [13.6, 1.5], iris_pheomelanin_ring: [6.8, 2.1],
    hair_eumelanin: [14.1, 1.2], hair_pheomelanin_red: [1.3, 1.3],
    hair_curl_kink: [4.8, 2.4], hair_caliber_density: [9.8, 2.0],
    canities_graying_onset: [8.2, 2.3],
    x_androgen_receptor: [9.0, 2.3], x_facial_hair_pattern: [9.4, 2.4],
    x_scalp_hairline: [6.8, 2.5],
  }),
  east_asian_maritime: Object.freeze({
    stature_axial: [6.8, 2.2], limb_allometry: [7.0, 2.0],
    biacromial_clavicula: [7.5, 2.0], thoracic_depth: [7.6, 2.0],
    cephalic_index: [9.0, 2.1], supraorbital_brow: [6.6, 2.0],
    interocular_spacing: [8.4, 2.0], palpebral_aperture: [6.4, 1.9],
    canthal_tilt_epicanthus: [11.2, 2.1],
    nasal_bridge_height: [6.4, 2.0], nasal_dorsum_profile: [7.0, 2.0],
    nasal_tip_projection: [7.0, 1.9], nasal_alae_width: [8.2, 2.0],
    zygomatic_prominence: [10.4, 2.0], maxillary_prognathism: [7.4, 1.9],
    mandibular_breadth: [8.6, 2.1], mental_chin_form: [7.4, 2.0],
    vermilion_lip_fullness: [8.2, 2.0],
    skin_eumelanin_a: [5.4, 1.7], skin_eumelanin_b: [5.2, 1.7],
    skin_pheomelanin_undertone: [9.6, 2.0],
    iris_eumelanin: [13.8, 1.3], iris_pheomelanin_ring: [6.5, 2.0],
    hair_eumelanin: [14.2, 1.1], hair_pheomelanin_red: [1.1, 1.1],
    hair_curl_kink: [1.4, 1.2], hair_caliber_density: [12.8, 1.6],
    canities_graying_onset: [9.6, 2.1],
    x_androgen_receptor: [6.0, 2.2], x_facial_hair_pattern: [4.2, 2.2],
    x_scalp_hairline: [4.0, 2.2],
  }),
  polynesian_hawaii: Object.freeze({
    stature_axial: [10.4, 2.1], limb_allometry: [8.4, 2.0],
    biacromial_clavicula: [10.2, 2.1], thoracic_depth: [9.8, 2.0],
    mesomorphy_muscle: [10.4, 2.0], skeletal_robusticity: [9.6, 2.0],
    cephalic_index: [8.2, 2.1], supraorbital_brow: [8.8, 2.0],
    interocular_spacing: [8.2, 2.0], palpebral_aperture: [8.4, 1.9],
    canthal_tilt_epicanthus: [6.2, 2.2],
    nasal_bridge_height: [8.0, 2.0], nasal_dorsum_profile: [7.8, 2.1],
    nasal_tip_projection: [7.6, 2.0], nasal_alae_width: [9.4, 2.0],
    zygomatic_prominence: [10.2, 2.0], maxillary_prognathism: [7.6, 1.9],
    mandibular_breadth: [9.2, 2.0], mental_chin_form: [8.6, 2.0],
    vermilion_lip_fullness: [9.4, 1.9],
    skin_eumelanin_a: [8.2, 1.6], skin_eumelanin_b: [8.0, 1.6],
    skin_pheomelanin_undertone: [10.2, 1.9],
    iris_eumelanin: [13.9, 1.2], iris_pheomelanin_ring: [6.8, 2.0],
    hair_eumelanin: [14.3, 1.0], hair_pheomelanin_red: [1.1, 1.0],
    hair_curl_kink: [6.4, 2.5], hair_caliber_density: [12.4, 1.7],
    canities_graying_onset: [9.0, 2.2],
    x_androgen_receptor: [7.6, 2.2], x_facial_hair_pattern: [6.0, 2.2],
    x_scalp_hairline: [3.2, 2.0],
  }),
});

// Deterministic path-addressed PRNG (order-independent substreams mirroring forestmodeler rng.py).
function hgHashU32(seed, tag, a = 0, b = 0) {
  let h = (Math.imul((seed | 0) ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul((a | 0) + 17, 0xc2b2ae35) ^ Math.imul((b | 0) + 31, 0x27d4eb2f)) >>> 0;
  for (let i = 0; i < tag.length; i++) {
    h = Math.imul(h ^ tag.charCodeAt(i), 0x01000193) >>> 0;
  }
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0x297a2d39) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

function hgMakeStream(seed, tag, a = 0, b = 0) {
  let s = hgHashU32(seed, tag, a, b) || 0x6d2b79f5;
  const next = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const normal = (mean = 0, std = 1) => {
    const u1 = Math.max(1e-7, next());
    const u2 = next();
    return mean + std * Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(6.283185307179586 * u2);
  };
  return { next, normal };
}

const hgClamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const hgClampAllele = (v) => Math.max(0, Math.min(15, Math.round(v))) | 0;
const hgSmoothstep = (a, b, x) => {
  const t = hgClamp((x - a) / Math.max(b - a, 1e-6), 0, 1);
  return t * t * (3 - 2 * t);
};

export function sampleFounderHumanGenome(poolNameOrObj, seed, { sexXY = null, personId = 0 } = {}) {
  const pool = typeof poolNameOrObj === 'string'
    ? (ANCESTRY_ALLELE_POOLS[poolNameOrObj] ?? ANCESTRY_ALLELE_POOLS.iberian_atlantic)
    : (poolNameOrObj ?? ANCESTRY_ALLELE_POOLS.iberian_atlantic);
  const sexStream = hgMakeStream(seed, 'founder:sex', personId);
  const isXY = sexXY == null ? (sexStream.next() >= 0.5) : Boolean(sexXY);
  const maternal = new Uint8Array(HUMAN_GENOME_NUM_LOCI);
  const paternal = new Uint8Array(HUMAN_GENOME_NUM_LOCI);

  for (const spec of HUMAN_GENOME_LOCI) {
    const prior = pool[spec.name] ?? [7.5, 2.3];
    const [mean, std] = prior;
    const s = hgMakeStream(seed, `founder:allele:${spec.name}`, personId, spec.index);
    if (spec.mode === LOCUS_MODE.Y_LINKED) {
      maternal[spec.index] = 0;
      paternal[spec.index] = isXY ? hgClampAllele(s.normal(mean, std)) : 0;
    } else if (spec.mode === LOCUS_MODE.X_LINKED && isXY) {
      maternal[spec.index] = hgClampAllele(s.normal(mean, std));
      paternal[spec.index] = 0;
    } else {
      maternal[spec.index] = hgClampAllele(s.normal(mean, std));
      paternal[spec.index] = hgClampAllele(s.normal(mean, std));
    }
  }
  return {
    maternal,
    paternal,
    sexXY: isXY,
    personId: personId >>> 0,
    motherId: 0,
    fatherId: 0,
    generation: 0,
    mutationSalt: (hgMakeStream(seed, 'founder:salt', personId).next() * 65534 + 1) | 0,
    schemaVersion: HUMAN_GENOME_SCHEMA_VERSION,
  };
}

function hgDrawGameteChromosome(parent, specs, stream, mutationRate) {
  let homolog = stream.next() < 0.5 ? 0 : 1;
  const out = new Uint8Array(specs.length);
  let prevCm = null;
  for (let i = 0; i < specs.length; i++) {
    const spec = specs[i];
    if (prevCm !== null) {
      const dM = Math.max(0, spec.cmPos - prevCm) / 100.0;
      const pCross = 0.5 * (1.0 - Math.exp(-2.0 * dM));
      if (stream.next() < pCross) homolog ^= 1;
    }
    prevCm = spec.cmPos;
    let allele = homolog === 0 ? parent.maternal[spec.index] : parent.paternal[spec.index];
    if (mutationRate > 0 && stream.next() < mutationRate) {
      allele = hgClampAllele(allele + (stream.next() < 0.5 ? -1 : 1));
    }
    out[i] = allele;
  }
  return out;
}

export function recombineHumanGenomes(mother, father, seed, { childId = 0, sexXY = null, mutationRate = 0.015 } = {}) {
  if (!mother || !father) throw new Error('recombineHumanGenomes requires both mother and father');
  const sexStream = hgMakeStream(seed, 'meiosis:sex', childId, mother.personId ^ father.personId);
  const isXY = sexXY == null ? (sexStream.next() >= 0.5) : Boolean(sexXY);
  const maternal = new Uint8Array(HUMAN_GENOME_NUM_LOCI);
  const paternal = new Uint8Array(HUMAN_GENOME_NUM_LOCI);

  for (const [chrom, specs] of HUMAN_CHROMOSOME_LINKAGE) {
    if (chrom === 'ChrX') {
      const mStream = hgMakeStream(seed, 'meiosis:mother_x', childId);
      const mGam = hgDrawGameteChromosome(mother, specs, mStream, mutationRate);
      const fStream = hgMakeStream(seed, 'meiosis:father_x', childId);
      for (let i = 0; i < specs.length; i++) {
        const idx = specs[i].index;
        maternal[idx] = mGam[i];
        if (!isXY) {
          let a = father.maternal[idx];
          if (mutationRate > 0 && fStream.next() < mutationRate) a = hgClampAllele(a + (fStream.next() < 0.5 ? -1 : 1));
          paternal[idx] = a;
        } else {
          paternal[idx] = 0;
        }
      }
    } else if (chrom === 'ChrY') {
      const yStream = hgMakeStream(seed, 'meiosis:father_y', childId);
      for (let i = 0; i < specs.length; i++) {
        const idx = specs[i].index;
        maternal[idx] = 0;
        if (isXY) {
          let a = father.paternal[idx];
          if (mutationRate > 0 && yStream.next() < mutationRate) a = hgClampAllele(a + (yStream.next() < 0.5 ? -1 : 1));
          paternal[idx] = a;
        } else {
          paternal[idx] = 0;
        }
      }
    } else {
      const mStream = hgMakeStream(seed, `meiosis:mother:${chrom}`, childId);
      const fStream = hgMakeStream(seed, `meiosis:father:${chrom}`, childId);
      const mGam = hgDrawGameteChromosome(mother, specs, mStream, mutationRate);
      const fGam = hgDrawGameteChromosome(father, specs, fStream, mutationRate);
      for (let i = 0; i < specs.length; i++) {
        const idx = specs[i].index;
        maternal[idx] = mGam[i];
        paternal[idx] = fGam[i];
      }
    }
  }
  return {
    maternal,
    paternal,
    sexXY: isXY,
    personId: childId >>> 0,
    motherId: mother.personId >>> 0,
    fatherId: father.personId >>> 0,
    generation: Math.min(255, Math.max(mother.generation || 0, father.generation || 0) + 1),
    mutationSalt: (hgMakeStream(seed, 'meiosis:salt', childId).next() * 65534 + 1) | 0,
    schemaVersion: HUMAN_GENOME_SCHEMA_VERSION,
  };
}

export function packHumanGenome(genome, out = new Uint32Array(HUMAN_GENOME_WORDS), offset = 0) {
  for (let w = 0; w < 12; w++) out[offset + w] = 0;
  for (let k = 0; k < HUMAN_GENOME_NUM_LOCI; k++) {
    const b = (genome.maternal[k] & 0xf) | ((genome.paternal[k] & 0xf) << 4);
    out[offset + (k >> 2)] = (out[offset + (k >> 2)] | (b << ((k & 3) * 8))) >>> 0;
  }
  const hdr = (
    (genome.sexXY ? 1 : 0)
    | (((genome.schemaVersion ?? HUMAN_GENOME_SCHEMA_VERSION) & 0x7f) << 1)
    | (((genome.generation ?? 0) & 0xff) << 8)
    | (((genome.mutationSalt ?? 1) & 0xffff) << 16)
  ) >>> 0;
  out[offset + 12] = hdr;
  out[offset + 13] = (genome.personId ?? 0) >>> 0;
  out[offset + 14] = (genome.motherId ?? 0) >>> 0;
  out[offset + 15] = (genome.fatherId ?? 0) >>> 0;
  return out;
}

export function unpackHumanGenome(words, offset = 0) {
  const maternal = new Uint8Array(HUMAN_GENOME_NUM_LOCI);
  const paternal = new Uint8Array(HUMAN_GENOME_NUM_LOCI);
  for (let k = 0; k < HUMAN_GENOME_NUM_LOCI; k++) {
    const b = (words[offset + (k >> 2)] >>> ((k & 3) * 8)) & 0xff;
    maternal[k] = b & 0xf;
    paternal[k] = (b >>> 4) & 0xf;
  }
  const hdr = words[offset + 12] >>> 0;
  return {
    maternal,
    paternal,
    sexXY: (hdr & 1) !== 0,
    schemaVersion: (hdr >>> 1) & 0x7f,
    generation: (hdr >>> 8) & 0xff,
    mutationSalt: (hdr >>> 16) & 0xffff,
    personId: words[offset + 13] >>> 0,
    motherId: words[offset + 14] >>> 0,
    fatherId: words[offset + 15] >>> 0,
  };
}

export function expressLocusValue(mat, pat, mode, sexXY) {
  const m = mat * (1.0 / 15.0);
  const p = pat * (1.0 / 15.0);
  if (mode === LOCUS_MODE.ADDITIVE) return 0.5 * (m + p);
  if (mode === LOCUS_MODE.PARTIAL_DOMINANT) {
    const hi = m >= p ? m : p;
    const lo = m >= p ? p : m;
    return 0.65 * hi + 0.35 * lo;
  }
  if (mode === LOCUS_MODE.DOMINANT_HIGH) {
    const hi = m >= p ? m : p;
    const lo = m >= p ? p : m;
    return 0.85 * hi + 0.15 * lo;
  }
  if (mode === LOCUS_MODE.RECESSIVE_HIGH) {
    const lo = m >= p ? p : m;
    return 0.80 * lo + 0.10 * (m + p);
  }
  if (mode === LOCUS_MODE.X_LINKED) return sexXY ? m : 0.5 * (m + p);
  if (mode === LOCUS_MODE.Y_LINKED) return sexXY ? p : 0.0;
  return 0.5 * (m + p);
}

// Bit-exact mirror of forestmodeler/gardenplans/human_genome.py::express_phenotype.
export function expressHumanPhenotype(genome, { ageYears = 28.0, nutrition = 1.0, activity = 0.5 } = {}) {
  const age = hgClamp(Number(ageYears) || 28.0, 1.0, 95.0);
  const nutr = hgClamp(Number(nutrition) || 1.0, 0.70, 1.15);
  const act = hgClamp(Number(activity) || 0.5, 0.0, 1.0);
  const xy = Boolean(genome.sexXY);

  const u = new Float32Array(HUMAN_GENOME_NUM_LOCI);
  const z = new Float32Array(HUMAN_GENOME_NUM_LOCI);
  for (let i = 0; i < HUMAN_GENOME_NUM_LOCI; i++) {
    const v = expressLocusValue(genome.maternal[i], genome.paternal[i], HUMAN_GENOME_LOCI[i].mode, xy);
    u[i] = v;
    z[i] = 2.0 * v - 1.0;
  }

  const childness = hgClamp((15.5 - age) / 10.5, 0.0, 1.0);
  const puberty = hgSmoothstep(11.5, 19.0, age);
  const elderness = hgSmoothstep(50.0, 78.0, age);

  const arSens = u[42];
  const yVir = xy ? u[46] : 0.0;
  const yShox = xy ? u[47] : 0.0;
  const vir = puberty * (xy ? (0.55 + 0.45 * yVir) * (0.60 + 0.40 * arSens) : 0.08 * arSens);

  let ageHeightFrac;
  if (age < 12.5) {
    const t = hgClamp((age - 1.0) / 11.5, 0.0, 1.0);
    ageHeightFrac = 0.44 + 0.41 * Math.pow(t, 0.78);
  } else if (age < 19.0) {
    const t = hgClamp((age - 12.5) / 6.5, 0.0, 1.0);
    ageHeightFrac = 0.85 + 0.15 * (1.0 - (1.0 - t) * (1.0 - t));
  } else {
    ageHeightFrac = 1.0 - 0.032 * elderness;
  }

  const adultBase = 1.60 + (xy ? 0.075 : 0.0) + 0.045 * yShox;
  const adultGenetic = adultBase * (1.0 + 0.078 * z[0] + 0.018 * z[1]) * (0.90 + 0.10 * nutr);
  const statureM = hgClamp(adultGenetic * ageHeightFrac, 0.72, 2.08);
  const statureScale = statureM / (xy ? REF_ADULT_HEIGHT_MALE_M : REF_ADULT_HEIGHT_FEMALE_M);

  const limbRatio = Math.tanh(0.85 * z[1] - 0.35 * childness);
  const brachialIndex = Math.tanh(0.85 * z[2]);
  const cruralIndex = Math.tanh(0.85 * z[3]);
  const claviculaWidth = Math.tanh(0.85 * z[4] + 0.24 * vir - 0.30 * childness);
  const thoracicDepth = Math.tanh(0.85 * z[5] + 0.16 * vir + 0.12 * z[7]);
  const pelvisWidth = Math.tanh(0.85 * z[6] + (xy ? 0.0 : 0.28 * puberty) - 0.22 * childness);
  const robusticity = Math.tanh(0.85 * z[7] + 0.14 * vir);
  const cervicalLength = Math.tanh(0.85 * z[8] - 0.12 * elderness);
  const acralScale = Math.tanh(0.85 * z[9] + 0.10 * z[7]);

  const muscleMass = Math.tanh(0.85 * z[10] + 0.35 * (act - 0.5) + 0.22 * vir - 0.25 * elderness - 0.35 * childness);
  const adiposity = Math.tanh(0.85 * z[11] + 0.55 * (nutr - 1.0) + 0.22 * elderness - 0.20 * (act - 0.5) - 0.30 * childness);
  const gynoidAndroid = Math.tanh(0.85 * z[12] + (xy ? 0.28 : -0.32) * puberty + 0.18 * elderness);
  const buccalFat = Math.tanh(0.85 * z[13] + 0.35 * adiposity + 0.22 * childness - 0.28 * elderness);

  const adultF = 1.0 - 0.55 * childness;
  const rawFace = [
    z[14], z[15], z[16], z[17] + 0.32 * vir, z[18], z[19], z[20], z[21], z[22],
    z[23], z[24], z[25], z[26], z[27] + 0.28 * vir, z[28] + 0.20 * vir, z[29], z[30],
  ];
  let fSq = 1e-6;
  for (let i = 0; i < rawFace.length; i++) fSq += rawFace[i] * rawFace[i];
  const fCap = Math.min(1.0, 2.85 / Math.sqrt(fSq)) * adultF;
  const cf = rawFace.map((v) => Math.tanh(0.95 * v * fCap));
  const facialMuscleTone = hgClamp(0.65 + 0.35 * u[31], 0.55, 1.15);

  const eumel = hgClamp(0.54 * u[32] + 0.46 * u[33], 0.0, 1.0);
  const pheo = u[34];
  const tau = 0.20 + 2.65 * Math.pow(eumel, 1.38);
  const skinRGB = [
    hgClamp((0.46 + 0.05 * (pheo - 0.5)) * Math.exp(-0.88 * tau), 0.018, 0.44),
    hgClamp((0.28 + 0.03 * (pheo - 0.5) - 0.025 * (1.0 - eumel) * Math.max(0.0, pheo - 0.5)) * Math.exp(-1.14 * tau), 0.008, 0.28),
    hgClamp((0.20 - 0.045 * (pheo - 0.5)) * Math.exp(-1.38 * tau), 0.005, 0.20),
  ];
  const skinFreckle = hgClamp((1.0 - eumel) * Math.max(0.0, u[34] - 0.45) * 1.45 * (0.55 + 0.45 * u[38]), 0.0, 1.0);

  const irisMel = u[35];
  const irisLip = u[36];
  const irisRayleigh = hgClamp(1.0 - hgSmoothstep(0.18, 0.72, irisMel), 0.0, 1.0);
  const darkIn = [0.042, 0.018, 0.007], darkMid = [0.016, 0.007, 0.003];
  const hazelIn = [0.088, 0.056, 0.018], hazelMid = [0.032, 0.040, 0.024];
  const blueIn = [0.046 + 0.048 * irisLip, 0.068 + 0.032 * irisLip, 0.095 - 0.035 * irisLip];
  const blueMid = [0.018 + 0.020 * irisLip, 0.044 + 0.024 * irisLip, 0.078 - 0.030 * irisLip];
  const tMid = hgSmoothstep(0.30, 0.82, irisMel);
  const irisInnerRGB = [0, 1, 2].map((c) => hgClamp((blueIn[c] * irisRayleigh + hazelIn[c] * (1.0 - irisRayleigh)) * (1.0 - tMid) + darkIn[c] * tMid, 0.005, 0.22));
  const irisMidRGB = [0, 1, 2].map((c) => hgClamp((blueMid[c] * irisRayleigh + hazelMid[c] * (1.0 - irisRayleigh)) * (1.0 - tMid) + darkMid[c] * tMid, 0.003, 0.16));
  const irisLimbal = hgClamp(0.55 + 0.35 * irisLip + 0.10 * (1.0 - elderness), 0.35, 1.0);

  const hEu = u[37], hRed = u[38];
  const hTau = 0.55 + 4.40 * Math.pow(hEu, 1.35);
  const mc1r = hgSmoothstep(0.56, 0.92, hRed) * (1.0 - 0.85 * hgSmoothstep(0.45, 0.82, hEu));
  const hairRGB = [
    hgClamp(Math.exp(-0.92 * hTau) * 0.68 * (1.0 - mc1r) + 0.26 * mc1r, 0.004, 0.58),
    hgClamp(Math.exp(-1.18 * hTau) * 0.52 * (1.0 - mc1r) + 0.052 * mc1r, 0.0035, 0.42),
    hgClamp(Math.exp(-1.55 * hTau) * 0.26 * (1.0 - mc1r) + 0.011 * mc1r, 0.003, 0.22),
  ];

  const grayOnset = 32.0 + 36.0 * u[41];
  const hairGrayFraction = hgSmoothstep(grayOnset, grayOnset + 26.0, age);
  const hairCurlKink = u[39];
  const hairCaliber = u[40];
  const eyebrowFullness = hgClamp(0.32 + 0.48 * u[40] + 0.20 * vir, 0.20, 1.0);
  const hairlineRecession = hgClamp(u[44] * hgSmoothstep(24.0, 62.0, age) * (0.85 * vir + 0.15 * (xy ? 1.0 : 0.05)), 0.0, 1.0);

  const beardAge = hgSmoothstep(16.0, 29.0, age);
  const androgenDrive = xy ? arSens * (0.45 + 0.55 * yVir) * beardAge : 0.0;
  const patV = u[43];
  const beardMustache = hgClamp(androgenDrive * (0.45 + 0.70 * patV), 0.0, 1.0);
  const beardChin = hgClamp(androgenDrive * (0.38 + 0.78 * patV), 0.0, 1.0);
  const beardCheekJaw = hgClamp(androgenDrive * Math.max(0.0, patV - 0.18) * 1.25, 0.0, 1.0);
  const dermalWrinkle = hgClamp(hgSmoothstep(32.0, 80.0, age) * (1.20 - 0.45 * u[45]), 0.0, 1.0);

  return {
    sexXY: xy, ageYears: age, nutrition: nutr, activity: act,
    childness, puberty, elderness,
    statureM, statureScale, limbRatio, brachialIndex, cruralIndex,
    claviculaWidth, thoracicDepth, pelvisWidth, robusticity, cervicalLength, acralScale,
    muscleMass, adiposity, gynoidAndroid, buccalFat,
    cephalicIndex: cf[0], faceHeight: cf[1], frontalBossing: cf[2], browRidge: cf[3],
    eyeSpacing: cf[4], palpebralHeight: cf[5], canthalEpicanthus: cf[6],
    noseBridgeHeight: cf[7], noseDorsumProfile: cf[8], noseTipProjection: cf[9], noseAlaeWidth: cf[10],
    zygomaProminence: cf[11], maxillaPrognathism: cf[12], mandibleBreadth: cf[13],
    chinProjection: cf[14], lipFullness: cf[15], auriculaScale: cf[16], facialMuscleTone,
    skinRGB, skinFreckle, irisInnerRGB, irisMidRGB, irisLimbal, irisRayleigh,
    hairRGB, hairGrayFraction, hairCurlKink, hairCaliber, eyebrowFullness, hairlineRecession,
    beardMustache, beardChin, beardCheekJaw, dermalWrinkle,
  };
}

// Select the founding allele-frequency pool for an unrelated townsperson/sailor given historical port demographics.
export function foundingPoolForPerson({ personId = 0, familyId = -1, indigenous = false, cultureId = null, africanShare = 0.10, northernShare = 0.0, regionalCulture = 'european' } = {}) {
  if (indigenous) {
    if (cultureId === 'polynesian-hawaii') return 'polynesian_hawaii';
    if (cultureId === 'caribbean') return 'caribbean_taino';
    if (cultureId === 'maya') return 'mesoamerican_maya';
    if (cultureId === 'andean') return 'andean_quechua';
    return 'algonquian_woodland';
  }
  // Key founding ancestry on familyId when present so siblings & parents in the same founding household share lineage coherence!
  const key = familyId >= 0 ? (familyId + 1) : (personId + 1);
  const r = hgHashU32(0x51a7f3, 'pool', key) / 4294967296;
  if (regionalCulture === 'ancient-egypt') {
    if (r < 0.18) return 'west_central_african';
    return 'nile_egyptian';
  }
  if (regionalCulture === 'ottoman' || regionalCulture === 'maghreb' || regionalCulture === 'hormuz') {
    if (r < africanShare) return 'west_central_african';
    if (r < africanShare + 0.08) return 'iberian_atlantic';
    return 'mediterranean_levantine';
  }
  if (regionalCulture === 'swahili') {
    if (r < africanShare) return 'west_central_african';
    return 'mediterranean_levantine';
  }
  if (regionalCulture === 'indian') {
    if (r < africanShare * 0.5) return 'west_central_african';
    if (r < africanShare * 0.5 + 0.14) return 'iberian_atlantic';
    if (r < africanShare * 0.5 + 0.24) return 'mediterranean_levantine';
    return 'south_asian_monsoon';
  }
  if (regionalCulture === 'malay') {
    if (r < 0.10) return 'iberian_atlantic';
    if (r < 0.55) return 'south_asian_monsoon';
    return 'east_asian_maritime';
  }
  if (regionalCulture === 'east-asian') {
    if (r < 0.08) return 'iberian_atlantic';
    return 'east_asian_maritime';
  }
  if (r < africanShare) return 'west_central_african';
  if (r < africanShare + northernShare) return 'northern_european';
  return 'iberian_atlantic';
}

// Resolve a whole town's pedigree into true inherited diploid genomes (parents resolved before children, memoized by id).
// Accepts souls carrying { id, sex, motherId, fatherId, familyId } and returns a Map(id -> genome).
export function resolvePedigreeGenomes(souls, {
  worldSeed = 1550,
  indigenous = false,
  cultureId = null,
  africanShare = 0.10,
  northernShare = 0.0,
  regionalCulture = 'european',
} = {}) {
  const byId = new Map();
  for (const s of souls || []) {
    if (s && Number.isInteger(s.id)) byId.set(s.id, s);
  }
  const cache = new Map();
  const visiting = new Set();

  const resolveOne = (id, hintSexXY = null, hintFamily = -1) => {
    if (cache.has(id)) return cache.get(id);
    const rec = byId.get(id);
    const sexXY = rec ? (rec.sex !== 'f' && rec.sex !== 'female') : (hintSexXY ?? true);
    const fam = rec && Number.isInteger(rec.familyId) ? rec.familyId : hintFamily;
    if (!rec || (!rec.motherId && !rec.fatherId) || visiting.has(id)) {
      const pool = foundingPoolForPerson({ personId: id, familyId: fam, indigenous, cultureId, africanShare, northernShare, regionalCulture });
      const g = sampleFounderHumanGenome(pool, worldSeed, { sexXY, personId: id });
      cache.set(id, g);
      return g;
    }
    visiting.add(id);
    const moId = rec.motherId || (id * 2 + 1000001);
    const faId = rec.fatherId || (id * 2 + 1000002);
    const mo = resolveOne(moId, false, fam);
    const fa = resolveOne(faId, true, fam);
    visiting.delete(id);
    const child = recombineHumanGenomes(mo, fa, worldSeed ^ (id * 2654435761), { childId: id, sexXY });
    cache.set(id, child);
    return child;
  };

  for (const s of souls || []) {
    if (s && Number.isInteger(s.id)) resolveOne(s.id);
  }
  return cache;
}
