#!/usr/bin/env python3
# Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
"""Offline Gemini Nano Banana 3 (`gemini-nano-banana-3`) PBR surface baker for shallow-water marine fauna.

Generates 12 seamless macro biological surface textures (scales, crustacean chitin carapace, calcareous
mollusk shell ridges — STRICTLY 1:1 surface epidermis/shell micro-texture, NEVER whole animal outlines)
across three coastal taxonomic groups:
  Fish (layers 0..4):
    0: blue_tang          (Caribbean sapphire reef tang micro-scales)
    1: parrotfish         (Tropical turquoise-emerald hexagonal parrotfish scales)
    2: sergeant_major     (Silver-gold iridescent reef damselfish scales)
    3: sea_bream          (Mediterranean/Iberian silvery cycloid sea bream scales)
    4: atlantic_pollock   (Cold North Atlantic olive-bronze/silver gadoid skin & fine scales)
  Crustaceans (layers 5..8):
    5: spiny_lobster      (Caribbean mottled mahogany-amber/cream spiny carapace chitin)
    6: atlantic_lobster   (Downeast Maine deep slate-blue/olive speckled lobster shell chitin)
    7: shore_crab         (Temperate/Northern mottled olive-amber granular rock crab carapace)
    8: blue_crab          (Warm-temperate/subtropical olive-slate & cobalt-speckled crab carapace)
  Mollusks (layers 9..11):
    9: queen_conch        (Tropical cream-ochre calcareous conch shell with subtle pink-nacre sheen)
   10: giant_clam         (Fluted chalky cream-tan tridacna shell ribs with fine coralline growth lines)
   11: blue_mussel        (Glossy blue-black Mytilus edulis periostracum with fine concentric growth rings)

Packs all 12 species into two 2048x1536 (4x3 grid of 512x512 tiles) WebP PBR atlases:
  - `assets/marine-fauna/fauna-albedo.webp` (RGB = de-lit sRGB albedo, A = safe-alpha [128..255] iridescence/translucency)
  - `assets/marine-fauna/fauna-detail.webp` (RGB = OpenGL tangent normal, A = safe-alpha [128..255] PBR roughness)
"""
from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass
import hashlib
import json
from pathlib import Path
import sys
import tempfile

import numpy as np
from PIL import Image

WATERWORLD = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(Path(__file__).resolve().parent))

from nano_banana_pbr import (
    DEFAULT_MODEL,
    NanoBananaRequest,
    build_pretiled_2x2_input,
    clean_depth_map,
    convert_camera_normal_to_opengl,
    make_seamless_tile,
    run_nano_banana,
    split_grid_sheet,
)

TILE_SIZE = 512
GRID_COLS = 4
GRID_ROWS = 3
CACHE_TEX_DIR = WATERWORLD / ".cache" / "marine-fauna-pbr"


@dataclass(frozen=True)
class FaunaSurfaceSpec:
    key: str
    name: str
    group: str  # "fish" | "crustacean" | "mollusk"
    master_prompt: str
    pbr_notes: str
    rough_range: tuple[float, float]
    irid_strength: float


# Canonical layer order (0..11) matching js/marine-fauna.js MARINE_FAUNA_TYPES!
FAUNA_SPECIES: tuple[FaunaSurfaceSpec, ...] = (
    FaunaSurfaceSpec(
        key="blue_tang",
        name="Atlantic Blue Tang (Acanthurus coeruleus)",
        group="fish",
        master_prompt=(
            "Seamless tileable macro orthophoto texture of living Atlantic blue tang fish skin and ultra-fine overlapping "
            "ctenoid scales filling the ENTIRE frame edge-to-edge. Deep velvety royal cobalt-sapphire blue epidermis with "
            "delicate horizontal wavy pale-cerulean striae and microscopic overlapping scale micro-relief. STRICTLY pure "
            "continuous flat-lit skin surface texture ONLY: NO whole fish, NO fins, NO eyes, NO background, NO water, "
            "NO directional highlights, NO cast shadows. Diffuse studio lightbox, photorealistic marine biology macro."
        ),
        pbr_notes="microscopic overlapping ctenoid scale rows and fine longitudinal skin striae",
        rough_range=(0.16, 0.36),
        irid_strength=0.65,
    ),
    FaunaSurfaceSpec(
        key="parrotfish",
        name="Stoplight Parrotfish (Sparisoma viride)",
        group="fish",
        master_prompt=(
            "Seamless tileable macro orthophoto texture of living Caribbean stoplight parrotfish large overlapping cycloid "
            "scales filling the ENTIRE frame edge-to-edge. Luminous emerald-turquoise and jade-green diamond-shaped fish "
            "scales each rimmed with a delicate dusky rose-amber margin and fine radial striae. STRICTLY pure continuous "
            "flat-lit fish scale surface ONLY: NO whole fish, NO head, NO fins, NO eyes, NO water background, NO cast shadows."
        ),
        pbr_notes="distinct large imbricated hexagonal-diamond cycloid fish scale edges and radial ridges",
        rough_range=(0.15, 0.34),
        irid_strength=0.82,
    ),
    FaunaSurfaceSpec(
        key="sergeant_major",
        name="Sergeant Major Damselfish (Abudefduf saxatilis)",
        group="fish",
        master_prompt=(
            "Seamless tileable macro orthophoto texture of living tropical damselfish silvery-champagne overlapping cycloid "
            "scales filling the ENTIRE frame edge-to-edge. Bright pearlescent warm-silver and pale pale-gold iridescent "
            "fish scale pattern with crisp overlapping scale rims and microscopic guanine sheen. STRICTLY uniform continuous "
            "scale surface ONLY (NO black stripes, NO whole fish, NO fins, NO eyes, NO water, NO cast shadows)."
        ),
        pbr_notes="crisp overlapping pearlescent cycloid fish scales with delicate curved scale margins",
        rough_range=(0.14, 0.32),
        irid_strength=0.90,
    ),
    FaunaSurfaceSpec(
        key="sea_bream",
        name="White Sea Bream (Diplodus sargus)",
        group="fish",
        master_prompt=(
            "Seamless tileable macro orthophoto texture of living Mediterranean white sea bream silvery-platinum cycloid "
            "fish scales filling the ENTIRE frame edge-to-edge. Cool brushed-silver metallic fish scales with subtle "
            "olive-steel dorsal tint and fine overlapping crescent scale margins. STRICTLY pure continuous flat-lit "
            "scale surface ONLY: NO whole fish, NO fins, NO eyes, NO background, NO cast shadows."
        ),
        pbr_notes="neatly shingled silver cycloid fish scales with subtle curved edge steps",
        rough_range=(0.14, 0.32),
        irid_strength=0.85,
    ),
    FaunaSurfaceSpec(
        key="atlantic_pollock",
        name="Atlantic Pollock (Pollachius virens)",
        group="fish",
        master_prompt=(
            "Seamless tileable macro orthophoto texture of living cold-water North Atlantic pollock skin and very fine "
            "overlapping scales filling the ENTIRE frame edge-to-edge. Sleek dark olive-bronze and gunmetal-greenish "
            "dorsal fish epidermis mottled with subtle silvery-olive scale shimmer and microscopic sensory pores. STRICTLY "
            "pure continuous flat-lit skin texture ONLY: NO whole fish, NO fins, NO eyes, NO background, NO cast shadows."
        ),
        pbr_notes="very fine tight-packed cold-water fish scales and smooth mucous dermis micro-grain",
        rough_range=(0.18, 0.38),
        irid_strength=0.55,
    ),
    FaunaSurfaceSpec(
        key="spiny_lobster",
        name="Caribbean Spiny Lobster (Panulirus argus)",
        group="crustacean",
        master_prompt=(
            "Seamless tileable macro orthophoto texture of living Caribbean spiny lobster calcified chitin carapace surface "
            "filling the ENTIRE frame edge-to-edge. Rich mottled mahogany-rust, warm ochre-amber, and scattered pale-cream "
            "ocelli spots on pebbled tuberculate crustacean shell with tiny calcified nodules and fine pores. STRICTLY pure "
            "continuous flat-lit carapace texture ONLY: NO whole lobster, NO legs, NO antennae, NO eyes, NO cast shadows."
        ),
        pbr_notes="pebbled tuberculate crustacean carapace chitin with small rounded calcified bumps and micro-pores",
        rough_range=(0.28, 0.56),
        irid_strength=0.22,
    ),
    FaunaSurfaceSpec(
        key="atlantic_lobster",
        name="American / Atlantic Lobster (Homarus americanus)",
        group="crustacean",
        master_prompt=(
            "Seamless tileable macro orthophoto texture of living cold-water Downeast Maine Atlantic lobster carapace chitin "
            "filling the ENTIRE frame edge-to-edge. Deep mottled dark greenish-slate, dark bronze-mahogany, and fine blue-black "
            "speckling over smooth-pitted calcified crustacean shell with tiny sensory pit pores. STRICTLY pure continuous "
            "flat-lit shell surface ONLY (uncooked living dark olive-blue-brown color, NOT boiled red): NO whole lobster, "
            "NO claws, NO legs, NO background, NO cast shadows."
        ),
        pbr_notes="smooth calcified lobster chitin shell speckled with tiny recessed sensory pores and faint sutures",
        rough_range=(0.24, 0.48),
        irid_strength=0.25,
    ),
    FaunaSurfaceSpec(
        key="shore_crab",
        name="Atlantic Rock / Green Shore Crab (Carcinus maenas)",
        group="crustacean",
        master_prompt=(
            "Seamless tileable macro orthophoto texture of living intertidal rock shore crab calcified carapace filling "
            "the ENTIRE frame edge-to-edge. Mottled dark olive-moss, russet-ochre, and weathered grey-tan granular crab "
            "shell with fine pebbled tubercles and subtle blotched camouflage markings. STRICTLY pure continuous flat-lit "
            "carapace texture ONLY: NO whole crab, NO legs, NO claws, NO eyes, NO rocks, NO cast shadows."
        ),
        pbr_notes="finely granulated pebbled intertidal crab carapace chitin with tiny irregular nodules",
        rough_range=(0.36, 0.68),
        irid_strength=0.14,
    ),
    FaunaSurfaceSpec(
        key="blue_crab",
        name="Atlantic Blue Crab (Callinectes sapidus)",
        group="crustacean",
        master_prompt=(
            "Seamless tileable macro orthophoto texture of living Atlantic blue crab carapace chitin filling the ENTIRE "
            "frame edge-to-edge. Rich olive-slate and teal-greenish-brown swimming-crab shell subtly dappled with soft "
            "cobalt-blue and muted cream micro-granules on finely pebbled calcified chitin. STRICTLY pure continuous "
            "flat-lit carapace surface ONLY: NO whole crab, NO claws, NO legs, NO eyes, NO background, NO cast shadows."
        ),
        pbr_notes="fine micro-granular swimming-crab chitin carapace with subtle recessed pores",
        rough_range=(0.26, 0.52),
        irid_strength=0.30,
    ),
    FaunaSurfaceSpec(
        key="queen_conch",
        name="Queen Conch (Aliger gigas)",
        group="mollusk",
        master_prompt=(
            "Seamless tileable macro orthophoto texture of living Caribbean queen conch calcified gastropod shell exterior "
            "filling the ENTIRE frame edge-to-edge. Warm sun-bleached cream, pale sandy-ochre, and faint rosy-blush "
            "calcium carbonate shell with closely spaced fine parallel growth striae, subtle chalky periostracum wear, "
            "and delicate spiral ridge corrugations. STRICTLY pure continuous flat-lit shell material ONLY: NO whole shell "
            "outline, NO spiral tip, NO sand, NO cast shadows."
        ),
        pbr_notes="parallel calcareous mollusk growth striae and low weathered aragonite shell ridges",
        rough_range=(0.48, 0.82),
        irid_strength=0.18,
    ),
    FaunaSurfaceSpec(
        key="giant_clam",
        name="Fluted Giant Clam (Tridacna maxima)",
        group="mollusk",
        master_prompt=(
            "Seamless tileable macro orthophoto texture of living tropical giant clam calcified white-ochre shell exterior "
            "filling the ENTIRE frame edge-to-edge. Heavy cream-ivory and warm beige-tan calcareous bivalve shell with "
            "pronounced parallel fluted growth lamellae, layered wavy scute scales, and faint olive-pink coralline "
            "mineral staining. STRICTLY pure continuous flat-lit shell surface ONLY: NO whole clam, NO mantle, NO water, NO cast shadows."
        ),
        pbr_notes="bold layered calcareous clam growth lamellae, curved aragonite scute flutes, and chalky pores",
        rough_range=(0.56, 0.88),
        irid_strength=0.12,
    ),
    FaunaSurfaceSpec(
        key="blue_mussel",
        name="Blue Mussel (Mytilus edulis)",
        group="mollusk",
        master_prompt=(
            "Seamless tileable macro orthophoto texture of living North Atlantic blue mussel shell periostracum surface "
            "filling the ENTIRE frame edge-to-edge. Deep glossy indigo-black and dark slate-violet bivalve shell crossed "
            "by crisp fine concentric growth lines, subtle bruised-blue satin luster, and tiny pale weathered calcite "
            "scratches. STRICTLY pure continuous flat-lit shell surface ONLY: NO whole mussel outlines, NO rocks, NO cast shadows."
        ),
        pbr_notes="crisp fine concentric bivalve shell growth lines and smooth glossy periostracum ridges",
        rough_range=(0.20, 0.48),
        irid_strength=0.45,
    ),
)


def build_fauna_pbr_sheet_prompt(spec: FaunaSurfaceSpec) -> str:
    if spec.group == "fish":
        bl_spec = (
            "- BOTTOM-LEFT quadrant: Grayscale IRIDESCENCE / GUANINE SCALE SHEEN map in place "
            "(bright #C8C8C8..#F5F5F5 = reflective overlapping scale plates catching underwater shimmer; "
            "darker #303030..#606060 = scale overlap seams and darker dermal grooves)."
        )
        br_spec = (
            "- BOTTOM-RIGHT quadrant: Grayscale PBR ROUGHNESS map in place "
            "(slick wet mucus-coated fish scales = dark gray #282828..#585858; scale overlap crevices = medium gray #707070..#A0A0A0)."
        )
    elif spec.group == "crustacean":
        bl_spec = (
            "- BOTTOM-LEFT quadrant: Grayscale relative CARAPACE HEIGHT / TUBERCLE RELIEF map in place "
            "(white #FFFFFF = raised calcified tubercles and shell nodules; black #000000 = recessed sensory pores and crevices)."
        )
        br_spec = (
            "- BOTTOM-RIGHT quadrant: Grayscale PBR ROUGHNESS map in place "
            "(wet satin calcified chitin shell = medium-dark gray #484848..#808080; chalky matte tubercles and pores = lighter gray #989898..#D0D0D0)."
        )
    else:
        bl_spec = (
            "- BOTTOM-LEFT quadrant: Grayscale relative SHELL RIDGE HEIGHT / NACRE LUSTER map in place "
            "(white #FFFFFF = raised calcareous growth ridges and fluted lamellae; black #000000 = deep growth grooves)."
        )
        br_spec = (
            "- BOTTOM-RIGHT quadrant: Grayscale PBR ROUGHNESS map in place "
            "(glossy periostracum or smooth nacre = dark-medium gray #383838..#707070; chalky calcareous ribs = light gray #A8A8A8..#E2E2E2)."
        )
    return (
        f"The input image is ALREADY a pre-tiled 2x2 grid containing four identical copies of the same macro biological "
        f"marine surface texture for {spec.name} ({spec.key}). Transform EACH quadrant STRICTLY IN PLACE at exact "
        f"1:1 pixel coordinates (DO NOT zoom, DO NOT crop, DO NOT shift, DO NOT rescale, ZERO margins, ZERO dividing lines, "
        f"ZERO text labels). Every scale edge, chitin tubercle, or shell growth line MUST stay at the EXACT same (x, y) "
        f"pixel position inside its quadrant as in the input:\n"
        f"- TOP-LEFT quadrant: De-lit flat-lit {spec.group} ALBEDO in place (remove all directional highlights and cast shadows; preserve true natural living marine pigments).\n"
        f"- TOP-RIGHT quadrant: True geometric camera-space SURFACE NORMAL map in place (+X right: R=(1-nx)/2, +Y up: G=(1+ny)/2, "
        f"+Z toward viewer: B=(1+nz)/2; flat surface is #8080FF). Represent ONLY true 3D physical relief ({spec.pbr_notes}); ignore flat pigment spots.\n"
        f"{bl_spec}\n"
        f"{br_spec}"
    )


def _bake_one_species(
    spec: FaunaSurfaceSpec,
    *,
    cache_dir: Path,
    size: int = TILE_SIZE,
    model: str = DEFAULT_MODEL,
    backend: str = "auto",
    force: bool = False,
) -> dict:
    sp_dir = cache_dir / spec.key
    sp_dir.mkdir(parents=True, exist_ok=True)
    raw_path = sp_dir / "raw_master.png"
    alb_p = sp_dir / "albedo.png"
    nrm_p = sp_dir / "normal.png"
    rgh_p = sp_dir / "roughness.png"
    ird_p = sp_dir / "iridescence.png"

    if not force and all(p.is_file() and p.stat().st_size > 4096 for p in (alb_p, nrm_p, rgh_p, ird_p)):
        return {"species": spec.key, "status": "cached"}

    # Stage 1: Photorealistic flat-lit 2K macro epidermis/scale/shell master
    if not force and raw_path.is_file() and raw_path.stat().st_size > 16384:
        stage1 = {"status": "existing"}
    else:
        req1 = NanoBananaRequest(
            prompt=spec.master_prompt,
            input_paths=(),
            model=model,
            image_size="2K",
            aspect_ratio="1:1",
            thinking_level="high",
        )
        stage1 = run_nano_banana(req1, raw_path, backend=backend)

    # Stage 2: Strict 1:1 in-place 2x2 PBR shader-sheet extraction
    with tempfile.TemporaryDirectory(prefix=f"nb3-fauna-{spec.key}-") as td:
        td_path = Path(td)
        pretiled = td_path / f"{spec.key}_pretiled_2x2.png"
        build_pretiled_2x2_input(raw_path, pretiled, quadrant_size=1024)
        sheet_out = td_path / f"{spec.key}_pbr_2x2.png"
        req2 = NanoBananaRequest(
            prompt=build_fauna_pbr_sheet_prompt(spec),
            input_paths=(pretiled,),
            model=model,
            image_size="2K",
            aspect_ratio="1:1",
            thinking_level="high",
        )
        stage2 = run_nano_banana(req2, sheet_out, backend=backend)

        sheet_im = Image.open(sheet_out).convert("RGB")
        raw_alb, raw_nrm, raw_bl, raw_rgh = split_grid_sheet(sheet_im, 2, 2)

        xy_scale = 0.85 if spec.group == "fish" else (1.05 if spec.group == "crustacean" else 1.15)
        z_floor = 0.65 if spec.group == "fish" else 0.50
        nrm_gl = convert_camera_normal_to_opengl(
            np.asarray(raw_nrm, dtype=np.uint8),
            invert_r=True,
            invert_g=False,
            xy_scale=xy_scale,
            z_floor=z_floor,
        )
        bl_clean = clean_depth_map(np.asarray(raw_bl.convert("L"), dtype=np.uint8), discontinuity_threshold=0.14)
        rgh_arr = np.asarray(raw_rgh.convert("L"), dtype=np.uint8)

        alb_tile = make_seamless_tile(raw_alb, size=size, is_normal=False, delight_strength=0.45, border_blend=0.14)
        nrm_tile = make_seamless_tile(Image.fromarray(nrm_gl, mode="RGB"), size=size, is_normal=True, delight_strength=0.0, border_blend=0.14)
        bl_tile = make_seamless_tile(Image.fromarray(bl_clean, mode="L"), size=size, is_normal=False, delight_strength=0.18, border_blend=0.14)
        rgh_tile = make_seamless_tile(Image.fromarray(rgh_arr, mode="L"), size=size, is_normal=False, delight_strength=0.15, border_blend=0.14)

        r_lo, r_hi = spec.rough_range
        rgh_f = np.clip(r_lo + (rgh_tile.astype(np.float32) / 255.0) * (r_hi - r_lo), r_lo, r_hi)
        rgh_u8 = np.clip(np.round(rgh_f * 255.0), 0, 255).astype(np.uint8)

        ird_f = np.clip((bl_tile.astype(np.float32) / 255.0) * spec.irid_strength, 0.04, 0.96)
        ird_u8 = np.clip(np.round(ird_f * 255.0), 0, 255).astype(np.uint8)

        Image.fromarray(alb_tile, mode="RGB").save(alb_p, format="PNG")
        Image.fromarray(nrm_tile, mode="RGB").save(nrm_p, format="PNG")
        Image.fromarray(rgh_u8, mode="L").save(rgh_p, format="PNG")
        Image.fromarray(ird_u8, mode="L").save(ird_p, format="PNG")

    return {
        "species": spec.key,
        "name": spec.name,
        "group": spec.group,
        "status": stage2.get("status", stage1.get("status", "ok")),
        "albedoSha256": hashlib.sha256(alb_p.read_bytes()).hexdigest(),
        "normalSha256": hashlib.sha256(nrm_p.read_bytes()).hexdigest(),
    }


def pack_fauna_atlases(cache_dir: Path, out_dir: Path, size: int = TILE_SIZE) -> None:
    out_dir.mkdir(parents=True, exist_ok=True)
    alb_grid = np.zeros((GRID_ROWS * size, GRID_COLS * size, 4), dtype=np.uint8)
    det_grid = np.zeros((GRID_ROWS * size, GRID_COLS * size, 4), dtype=np.uint8)
    det_grid[..., 0] = 128
    det_grid[..., 1] = 128
    det_grid[..., 2] = 255
    det_grid[..., 3] = 192

    for idx, spec in enumerate(FAUNA_SPECIES):
        sp_dir = cache_dir / spec.key
        alb = np.asarray(Image.open(sp_dir / "albedo.png").convert("RGB").resize((size, size), Image.Resampling.LANCZOS), dtype=np.uint8)
        ird = np.asarray(Image.open(sp_dir / "iridescence.png").convert("L").resize((size, size), Image.Resampling.LANCZOS), dtype=np.uint8)
        nrm = np.asarray(Image.open(sp_dir / "normal.png").convert("RGB").resize((size, size), Image.Resampling.LANCZOS), dtype=np.uint8)
        rgh = np.asarray(Image.open(sp_dir / "roughness.png").convert("L").resize((size, size), Image.Resampling.LANCZOS), dtype=np.uint8)

        r, c = divmod(idx, GRID_COLS)
        y0, y1 = r * size, (r + 1) * size
        x0, x1 = c * size, (c + 1) * size
        # Pack iridescence/roughness in safe [128..255] alpha range so WebP never degrades RGB/normal precision!
        alb_grid[y0:y1, x0:x1, :3] = alb
        alb_grid[y0:y1, x0:x1, 3] = np.clip(128 + np.round(ird.astype(np.float32) * (127.0 / 255.0)), 128, 255).astype(np.uint8)
        det_grid[y0:y1, x0:x1, :3] = nrm
        det_grid[y0:y1, x0:x1, 3] = np.clip(128 + np.round(rgh.astype(np.float32) * (127.0 / 255.0)), 128, 255).astype(np.uint8)

    alb_path = out_dir / "fauna-albedo.webp"
    det_path = out_dir / "fauna-detail.webp"
    Image.fromarray(alb_grid, mode="RGBA").save(alb_path, "WEBP", quality=92, method=6, exact=True)
    Image.fromarray(det_grid, mode="RGBA").save(det_path, "WEBP", quality=94, method=6, exact=True)
    print(f"wrote {alb_path.relative_to(WATERWORLD)}  {alb_grid.shape[1]}x{alb_grid.shape[0]}  {alb_path.stat().st_size / 1024:.1f} KB", flush=True)
    print(f"wrote {det_path.relative_to(WATERWORLD)}  {det_grid.shape[1]}x{det_grid.shape[0]}  {det_path.stat().st_size / 1024:.1f} KB", flush=True)


def main() -> None:
    ap = argparse.ArgumentParser(description="Bake 12 Nano Banana 3 PBR textures for Waterworld shallow-water marine fauna.")
    ap.add_argument("--cache", type=Path, default=CACHE_TEX_DIR)
    ap.add_argument("--out", type=Path, default=WATERWORLD / "assets" / "marine-fauna")
    ap.add_argument("--species", nargs="*", default=[s.key for s in FAUNA_SPECIES])
    ap.add_argument("--size", type=int, default=TILE_SIZE)
    ap.add_argument("--workers", type=int, default=6)
    ap.add_argument("--backend", default="auto")
    ap.add_argument("--force", action="store_true")
    ap.add_argument("--pack-only", action="store_true")
    args = ap.parse_args()

    by_key = {s.key: s for s in FAUNA_SPECIES}
    if not args.pack_only:
        with ThreadPoolExecutor(max_workers=max(1, args.workers)) as pool:
            futs = {
                pool.submit(
                    _bake_one_species,
                    by_key[k],
                    cache_dir=args.cache,
                    size=args.size,
                    backend=args.backend,
                    force=args.force,
                ): k
                for k in args.species
            }
            results = {}
            for fut in as_completed(futs):
                k = futs[fut]
                res = fut.result()
                results[k] = res
                print(f"  [{k:18s}] {res.get('status', 'ok')}", flush=True)
        args.cache.mkdir(parents=True, exist_ok=True)
        (args.cache / "provenance.json").write_text(json.dumps(results, indent=2) + "\n")

    pack_fauna_atlases(args.cache, args.out, size=args.size)


if __name__ == "__main__":
    main()
