// Copyright (c) 2026 Six Cailloux, LLC. MIT.
// What a tree's wood reflects, linear albedo: its bark, the mean over a mature stem, and its twigs, the year's shoots
// and their winter buds at the ends of its crown.
//
// A pack's bark pictures (forestmodeler's, and MaterialCraft's for the northern conifers) carry the bark's relief, ridge
// and fissure, light and dark; their colour is graded to `bark` on the GPU (js/wgsl/forest-continuum.js
// forestBarkReflected), so a bark's mean is its kind's wherever it is drawn: on a trunk near, on a card, on a far body.
// Bark is soil-like, its reflectance rising gently from the blue to the red, grey-brown and seldom half again as red as
// blue (Juola, Hovi and Rautiainen 2022, "A spectral analysis of stem bark for boreal and temperate tree species",
// Ecology and Evolution 12:e8718); some of the pictures ran three to five times as red as blue, and a winter wood stood
// rust-orange. A kind without `bark` keeps its picture's own colour (maple's, elm's and birch's are already grey).
//
// A crown's finest wood is the year's twigs: thin, smoother and redder or more purple than the bark, their buds darker
// still. A bare crown seen from afar is mostly twigs, so a winter wood is grey and grey-brown with a purple cast where
// birch, maple and their like stand. `twig` is that colour; wood takes it by how slender it is, and a bare crown far off
// wears it whole. Its slenderness is read from its bark map, which wraps a whole number of times round every stem
// whatever its girth (`wraps`, forestmodeler's once, MaterialCraft's conifers' twice), so the stem's girth is the
// length of a wrap however coarsely the cut has drawn it (js/wgsl/forest-continuum.js forestTwigTip).
export const FOREST_BARK = Object.freeze({
  oak: { bark: [0.105, 0.094, 0.082], twig: [0.085, 0.068, 0.058] }, // grey-brown, deeply furrowed; brown clustered buds
  chestnut: { bark: [0.112, 0.096, 0.08], twig: [0.095, 0.062, 0.052] }, // brown-grey, spiralling; red-brown shoots
  blueberry: { bark: [0.11, 0.095, 0.084], twig: [0.11, 0.046, 0.05] }, // grey-brown shredding canes; red winter stems
  larch: { bark: [0.12, 0.097, 0.08], twig: [0.095, 0.08, 0.066], wraps: 2 }, // grey-brown plates; buff shoots, dark spur buds
  fir: { bark: [0.13, 0.12, 0.108], wraps: 2 }, // smooth grey, blistered with resin; evergreen, its shoots under its needles
  maple: { twig: [0.1, 0.052, 0.058] }, // grey bark; red-purple shoots and buds
  birch: { twig: [0.082, 0.055, 0.068] }, // white bark; the purple-brown haze of its fine twigs
  elm: { twig: [0.08, 0.066, 0.06] }, // grey bark; grey-brown zigzag shoots
});

// Each of a pack's materials, in their order: { bark, twig, wraps } of its kind where it is a bark, bark or twig null
// where the kind has none; its foliage the twigs it hangs on ({ bark: null, twig, wraps }), which a bare crown's
// leaves draw where its cut has dropped them (js/wgsl/continuum-wind.js continuumCrownTwigs); null for any other.
export function forestBarkOfMaterials(prototypes) {
  return prototypes.flatMap((p) => p.nativeMaterials.map((m) => {
    const kind = FOREST_BARK[p.species];
    if (kind && m.name === 'bark') return { bark: kind.bark ?? null, twig: kind.twig ?? null, wraps: kind.wraps ?? 1 };
    if (kind?.twig && m.name.startsWith('foliage')) return { bark: null, twig: kind.twig, wraps: kind.wraps ?? 1 };
    return null;
  }));
}
