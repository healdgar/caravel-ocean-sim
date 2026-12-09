#!/usr/bin/env python3
# Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
"""Offline 2K Gemini Nano Banana 3 PBR pipeline for Waterworld animals.

Covers all 6 textured animal continuum species (keeping the 10 existing ANIMAL_CONTINUUM_TYPES intact):
  - Livestock (0..3): sheep, cattle, swine, horse
      Uses the proven pre-tiled 2x2 in-place trick (`build_pretiled_2x2_input`) directly on the
      existing 1024x1024 UV pelts so UV registration stays locked 1:1 with zero drift, replacing
      baked lighting with de-lit BaseColor albedo (`livestock-<sp>.jpg`) + packed OpenGL tangent
      normal (RGB) & linear roughness (A) detail map (`livestock-<sp>-detail.webp`).
  - Sea life (7..8): dolphin, shark
      Rasterizes an exact 1024x1024 UV layout guide directly from `js/dolphin-mesh.js` and
      `js/marine-mesh.js` (body countershading, eyes, mouth seam, shark 5 gill slits, and fin
      islands), synthesizes a 2K flat-lit photoreal UV skin atlas (Stage A), then runs pre-tiled
      2x2 in-place PBR extraction (Stage B) + UV-gutter edge dilation to produce
      `sea-{dolphin,shark}.jpg` and `sea-{dolphin,shark}-detail.webp`.

Usage:
  python3 scripts/nano-banana-animal-pbr.py --dry-run
  python3 scripts/nano-banana-animal-pbr.py --guides-only
  python3 scripts/nano-banana-animal-pbr.py --workers 3 --install --contact-out review.png
  python3 scripts/nano-banana-animal-pbr.py --species sheep --from-sheet sheet_2x2.png --out /tmp/out
"""
from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
import json
import os
from pathlib import Path
import subprocess
import sys
import time

import numpy as np
from PIL import Image, ImageDraw, ImageFont
from scipy.ndimage import binary_dilation, binary_erosion, distance_transform_edt, gaussian_filter

SCRIPTS_DIR = Path(__file__).resolve().parent
WATERWORLD_ROOT = SCRIPTS_DIR.parent
sys.path.insert(0, str(SCRIPTS_DIR))

from nano_banana_pbr import (
    DEFAULT_CACHE_DIR,
    DEFAULT_MODEL,
    NanoBananaRequest,
    build_pretiled_2x2_input,
    clean_depth_map,
    convert_camera_normal_to_opengl,
    run_nano_banana,
    split_grid_sheet,
)

SHARED_WATERWORLD_ROOT = Path("/Users/alexwall/dev/waterworld")
SHARED_CACHE_DIR = SHARED_WATERWORLD_ROOT / ".cache" / "nano-banana-3"
ASSET_DIR = WATERWORLD_ROOT / "assets" / "animal-continuum"

LIVESTOCK_SPECIES = ("sheep", "cattle", "swine", "horse")
SEA_SPECIES = ("dolphin", "shark")
ALL_SPECIES = LIVESTOCK_SPECIES + SEA_SPECIES

SPECIES_SPECS: dict[str, dict] = {
    "sheep": {
        "kind": "livestock",
        "albedo_file": "livestock-sheep.jpg",
        "detail_file": "livestock-sheep-detail.webp",
        "label": "Sheep (Merino / Churra)",
        "desc": "16th-century Iberian Merino/Churra sheep UV pelt atlas with thick curly off-white wool fleece, dark charcoal face, ears, legs, nostrils, eyes, and split hooves",
        "normal_detail": (
            "dense curly crimped wool fleece tufts and locks across the body islands, fine short facial hair and subtle "
            "eyelid/nostril/ear-fold contours on the dark head, and smooth grooved keratin ridges on the hooves; flat #8080FF in the solid UV background"
        ),
        "roughness_detail": (
            "very matte dry curly wool fleece (#E0E0E0 to #F5F5F5, roughness 0.88-0.96), moderately matte short dark facial "
            "hair (#B8B8B8 to #D0D0D0), and glossy dark eyes, moist nostrils, and hard hooves (#383838 to #585858)"
        ),
        "normal_xy_scale": 0.92,
        "normal_z_floor": 0.40,
        "rough_range": (0.20, 0.97),
    },
    "cattle": {
        "kind": "livestock",
        "albedo_file": "livestock-cattle.jpg",
        "detail_file": "livestock-cattle-detail.webp",
        "label": "Cattle (Barrosa / Mertolenga)",
        "desc": "16th-century Iberian red-brown cattle UV pelt atlas with short dense cowhide coat, pale curved horns, pale muzzle and dark nostrils, glossy eyes, ears, hooves, and tufted tail island",
        "normal_detail": (
            "fine directional short cowhide hair flow and subtle skin/shoulder folds across the torso and legs, concentric "
            "keratin growth ridges on the curved horns, crisp nostril/eye-rim detail on the face, fibrous tail-switch hairs, "
            "and vertical hoof keratin grain; flat #8080FF in the solid UV background"
        ),
        "roughness_detail": (
            "natural matte-satin short cattle hide (#A8A8A8 to #D4D4D4, roughness 0.66-0.83), drier tufted tail hair (#D8D8D8), "
            "satin keratin horns and hooves (#606060 to #828282), and glossy wet dark eyes and moist nostrils (#303030 to #484848)"
        ),
        "normal_xy_scale": 0.85,
        "normal_z_floor": 0.45,
        "rough_range": (0.20, 0.94),
    },
    "swine": {
        "kind": "livestock",
        "albedo_file": "livestock-swine.jpg",
        "detail_file": "livestock-swine-detail.webp",
        "label": "Swine (Porco Preto)",
        "desc": "16th-century Iberian Porco Preto black hog UV pelt atlas with two circular pelt islands of coarse directional black-charcoal hog bristles, wrinkled leathery skin, pale pinkish-grey snout disc, eyes, ears, and trotters",
        "normal_detail": (
            "coarse bristly directional hog hairs grouped in natural swirls and whorls, tough leathery skin creases and neck "
            "wrinkles underneath, pebbled textured snout disc and nostrils, and subtle eye/ear contours; flat #8080FF in the solid UV background"
        ),
        "roughness_detail": (
            "coarse matte-rough dark bristles and dusty hide (#B8B8B8 to #E0E0E0, roughness 0.72-0.88), slightly smoother "
            "oily snout skin (#787878 to #989898), and glossy dark eyes, wet nostrils, and hard trotters (#343434 to #545454)"
        ),
        "normal_xy_scale": 0.90,
        "normal_z_floor": 0.42,
        "rough_range": (0.20, 0.95),
    },
    "horse": {
        "kind": "livestock",
        "albedo_file": "livestock-horse.jpg",
        "detail_file": "livestock-horse-detail.webp",
        "label": "Horse (Lusitano)",
        "desc": "16th-century Iberian Lusitano bay horse UV pelt atlas with sleek short warm-chestnut-bay coat, dark flowing mane and separate lower-center tail island, expressive eyes, ears, muzzle, and hooves",
        "normal_detail": (
            "fine directional sleek horsehair coat flow following shoulder and flank musculature, long distinct coarse parallel "
            "hair strands along the dark mane and separate bottom-center tail island, fine muzzle/nostril/eyelid micro-relief, "
            "and vertical keratin hoof grain; flat #8080FF in the solid UV background"
        ),
        "roughness_detail": (
            "healthy satin-sheen brushed bay horse coat (#7C7C7C to #A8A8A8, roughness 0.48-0.66), coarser drier dark mane "
            "and tail strands (#B8B8B8 to #D2D2D2), soft velvety muzzle (#9C9C9C), and glossy wet dark eyes and polished dark "
            "keratin hooves (#303030 to #4C4C4C)"
        ),
        "normal_xy_scale": 0.82,
        "normal_z_floor": 0.48,
        "rough_range": (0.18, 0.92),
    },
    "dolphin": {
        "kind": "sea",
        "albedo_file": "sea-dolphin.jpg",
        "detail_file": "sea-dolphin-detail.webp",
        "label": "Dolphin (Tursiops truncatus)",
        "desc": "Atlantic bottlenose dolphin (Tursiops truncatus) UV skin texture atlas with upper bilateral body pelt (snout left, tail stock right, dark slate-blue-grey dorsal back at top fading smoothly to silver-grey flanks and pale pearlescent belly at bottom, crisp dark eye and subtle rostrum mouth seam) and three lower fin islands (dorsal fin bottom-left, pectoral fin bottom-center, tail fluke bottom-right)",
        "stage_a_prompt": (
            "The input image is an EXACT 1024x1024 3D UV texture map layout guide for an Atlantic bottlenose dolphin "
            "(Tursiops truncatus). Transform this UV texture atlas STRICTLY IN PLACE at exact 1:1 pixel coordinates "
            "(DO NOT zoom, DO NOT shift, DO NOT rotate, DO NOT crop, ZERO text, ZERO grid lines, ZERO borders). "
            "Keep EVERY UV island boundary, color zone, and anatomical marker at its EXACT pixel position:\n"
            "- UPPER RECTANGULAR UV ISLAND (full width, top half): This is a FLAT UNWRAPPED CYLINDRICAL UV SKIN SHEET — "
            "fill the ENTIRE rectangle edge-to-edge with continuous dolphin skin texture (DO NOT draw a floating dolphin "
            "silhouette or ocean background). Top edge = deep slate-blue-grey dorsal back, middle = cool silver-blue-grey "
            "lateral flank, bottom edge = smooth pale pearlescent cream-grey belly, matching the exact vertical gradient "
            "in the input. Render a crisp, realistic dark glossy dolphin eye with subtle dark eye-ring and fine eyelid "
            "crease at the EXACT dark eye oval, and a realistic restrained dark mouth crease along the EXACT dark mouth line.\n"
            "- LOWER THREE FIN UV ISLANDS: Fill each of the three fin polygon shapes edge-to-edge (dorsal fin bottom-left, "
            "pectoral flipper bottom-center, tail fluke bottom-right) with matching slate-blue-grey cetacean skin, darker "
            "leading edges, subtle mottled undersides, and faint pale trailing-edge sea-wear marks.\n"
            "Render ultra-detailed, flat-lit, shadowless photorealistic wet marine-mammal skin: supple taut cetacean dermis, "
            "subtle longitudinal hydrodynamic skin micro-ripples, natural organic pigment speckling/mottling, and authentic "
            "faint pale healed tooth-rake scars and natural scuffs across the flanks and fins. "
            "Keep the outer UV gutter cleanly color-matched to adjacent skin. ZERO directional sunlight, ZERO cast shadows, ZERO glossy white glare."
        ),
        "normal_detail": (
            "supple taut cetacean skin with subtle longitudinal hydrodynamic micro-ripples, fine recessed healed tooth-rake scar grooves, "
            "crisp eye orbital lid crease and subtle rostrum mouth seam indentation, and subtle trailing-edge fin ridges; smooth near-flat #8080FF in gutters"
        ),
        "roughness_detail": (
            "sleek supple low-roughness wet dolphin dermis (#404040 to #6A6A6A, roughness 0.25-0.42), slightly rougher pale healed scar "
            "lines and fin trailing notches (#7A7A7A to #9A9A9A), and ultra-glossy dark obsidian eye (#242424 to #323232)"
        ),
        "normal_xy_scale": 0.72,
        "normal_z_floor": 0.52,
        "rough_range": (0.16, 0.78),
    },
    "shark": {
        "kind": "sea",
        "albedo_file": "sea-shark.jpg",
        "detail_file": "sea-shark-detail.webp",
        "label": "Shark (Pelagic Carcharhinid)",
        "desc": "Pelagic oceanic shark UV skin texture atlas with upper bilateral body pelt (pointed snout left, tail peduncle right, dark pelagic steel-blue-grey dorsal back at top meeting crisp irregular mottled countershading into pale chalk-white belly at bottom, jet-black eye, ventral mouth seam, and five vertical dark gill slits) and five lower fin islands (1st dorsal fin bottom-left, pectoral fin lower-mid-left, vertical caudal tail fin lower-mid-right, 2nd dorsal fin mid-far-right, pelvic fin bottom-far-right)",
        "stage_a_prompt": (
            "The input image is an EXACT 1024x1024 3D UV texture map layout guide for a pelagic oceanic shark "
            "(great white / oceanic requiem shark). Transform this UV texture atlas STRICTLY IN PLACE at exact 1:1 pixel "
            "coordinates (DO NOT zoom, DO NOT shift, DO NOT rotate, DO NOT crop, ZERO text, ZERO grid lines, ZERO borders). "
            "Keep EVERY UV island boundary, color zone, eye, mouth, and ALL FIVE gill slits at their EXACT pixel coordinates:\n"
            "- UPPER RECTANGULAR UV ISLAND (full width, top half): This is a FLAT UNWRAPPED CYLINDRICAL UV SKIN SHEET — "
            "fill the ENTIRE rectangle edge-to-edge with continuous shark skin texture (DO NOT draw a floating shark "
            "silhouette or ocean background). Top half = deep pelagic steel-slate-blue-grey dorsal skin transitioning "
            "organically with realistic irregular mottled countershading into pale chalk-cream ventral belly along the "
            "bottom edge, matching the exact vertical layout in the input. Render a crisp jet-black predatory shark eye "
            "with subtle orbital crease at the EXACT dark eye oval, a realistic dark recessed ventral mouth line at the "
            "EXACT horizontal mouth line, and ALL FIVE deeply shadowed vertical curved gill slits with fleshy margins "
            "at the EXACT five vertical gill lines.\n"
            "- LOWER FIVE FIN UV ISLANDS: Fill each of the five fin polygon shapes edge-to-edge (tall 1st dorsal bottom-left, "
            "broad pectoral lower-center-left, large forked vertical caudal tail fin lower-center-right, small 2nd dorsal "
            "upper-far-right, small pelvic fin bottom-far-right) with matching tough steel-grey shark skin, darker dusky "
            "fin tips, pale trailing seams, and natural pelagic nicks.\n"
            "Render ultra-detailed, flat-lit, shadowless photorealistic shark skin: finely pebbled dermal denticle (shagreen) "
            "micro-grain, tiny dark ampullae of Lorenzini sensory pores near the left snout edge, subtle lateral-line seam, "
            "and authentic faint pale healed bite and reef scars along flanks and fins. "
            "Keep the outer UV gutter cleanly color-matched to adjacent skin. ZERO directional sunlight, ZERO cast shadows, ZERO white specular glare."
        ),
        "normal_detail": (
            "finely pebbled directional shark dermal denticle (placoid scale shagreen) micro-grain across the entire body and fins, "
            "FIVE deeply recessed crisp vertical gill slit grooves with folded gill margins, subtle lateral-line ridge, sensory snout pores, "
            "orbital eye rim, recessed ventral mouth crease, and crisp healed linear scar indentations; smooth near-flat #8080FF in gutters"
        ),
        "roughness_detail": (
            "distinctly rough sandpapery pebbled shark shagreen skin (#707070 to #A8A8A8, roughness 0.44-0.66), slightly smoother pale "
            "ventral belly (#646464 to #808080), dark matte recessed gill interiors and mouth seam (#C4C4C4 to #E2E2E2, roughness 0.77-0.89), "
            "and ultra-glossy jet-black eye (#242424 to #323232)"
        ),
        "normal_xy_scale": 0.88,
        "normal_z_floor": 0.44,
        "rough_range": (0.16, 0.90),
    },
}


def load_env_key_if_needed() -> None:
    """Populate GEMINI_API_KEY in-memory from repo or shared .env.local without logging it."""
    if os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_API_KEY"):
        return
    for env_file in (
        WATERWORLD_ROOT / ".env.local",
        WATERWORLD_ROOT / ".env",
        SHARED_WATERWORLD_ROOT / ".env.local",
        SHARED_WATERWORLD_ROOT / ".env",
    ):
        if not env_file.is_file():
            continue
        try:
            for raw in env_file.read_text(encoding="utf-8", errors="ignore").splitlines():
                line = raw.strip()
                if not line or line.startswith("#"):
                    continue
                if line.startswith("export "):
                    line = line[7:].strip()
                if "=" not in line:
                    continue
                k, v = line.split("=", 1)
                k = k.strip()
                if k in ("GEMINI_API_KEY", "GOOGLE_API_KEY"):
                    val = v.strip().strip('"').strip("'")
                    if val:
                        os.environ[k] = val
                        return
        except OSError:
            continue


def resolve_cache_dir(explicit: Path | None) -> Path:
    if explicit is not None:
        return explicit
    if SHARED_CACHE_DIR.is_dir():
        return SHARED_CACHE_DIR
    return DEFAULT_CACHE_DIR


def build_livestock_delight_prompt(species: str) -> str:
    spec = SPECIES_SPECS[species]
    return (
        f"The input image is a 3D UV texture pelt atlas for a {spec['desc']}. "
        f"Transform this UV texture STRICTLY IN PLACE at exact 1:1 pixel coordinates into a FULLY DE-LIT, "
        f"FLAT-LIT, SHADOWLESS 2K PBR BaseColor ALBEDO texture (DO NOT zoom, DO NOT crop, DO NOT shift, "
        f"DO NOT rotate, ZERO borders, ZERO text). Every UV island silhouette, eye, nostril, muzzle, ear, "
        f"horn, hoof, mane, tail, and coat boundary MUST stay at the EXACT same (x, y) pixel location:\n"
        f"- AGGRESSIVELY REMOVE all baked directional sunlight hot-spots, glossy white specular glare, and "
        f"dark baked under-belly / armpit / groin / leg-crevice ambient-occlusion shadows from the wool, hide, "
        f"bristles, and coat so the pelt has clean, uniform, overcast diffuse reflectance across back, flanks, "
        f"belly, and legs (ready for real-time 3D PBR lighting and shadow mapping).\n"
        f"- SHARPEN authentic fine natural pigment micro-detail (clean Merino fleece curls, rich short cowhide "
        f"hair strands, distinct Iberian black hog bristles, fine Lusitano bay coat hairs and dark mane/tail strands) "
        f"while preserving true dark eyes, moist dark nostrils, pale horns/muzzles, dark hooves, and matching UV gutter colors."
    )


def _neutralize_fin_macro_tilt(normal_u8: np.ndarray, mask: np.ndarray, *, v_split: float, sigma: float = 28.0) -> np.ndarray:
    """Remove low-frequency macro-bevel tilt on sea fin islands while preserving 100% of micro-detail normals."""
    h, w = normal_u8.shape[:2]
    y0 = int(round(h * v_split))
    if y0 >= h:
        return normal_u8
    out = normal_u8.copy()
    sub_n = out[y0:, :, :].astype(np.float32) / 255.0 * 2.0 - 1.0
    sub_m = mask[y0:, :].astype(np.float32)
    weight = gaussian_filter(sub_m, sigma=sigma, mode="nearest")
    for ch in (0, 1):
        low = gaussian_filter(sub_n[..., ch] * sub_m, sigma=sigma, mode="nearest") / np.maximum(weight, 1e-4)
        sub_n[..., ch] = sub_n[..., ch] - low * 0.88
    sub_n[..., 2] = np.maximum(sub_n[..., 2], 0.45)
    inv = 1.0 / np.maximum(np.sqrt(np.sum(sub_n * sub_n, axis=-1, keepdims=True)), 1e-6)
    sub_n *= inv
    out[y0:, :, 0] = np.clip(np.round((sub_n[..., 0] * 0.5 + 0.5) * 255.0), 0, 255).astype(np.uint8)
    out[y0:, :, 1] = np.clip(np.round((sub_n[..., 1] * 0.5 + 0.5) * 255.0), 0, 255).astype(np.uint8)
    out[y0:, :, 2] = np.clip(np.round((sub_n[..., 2] * 0.5 + 0.5) * 255.0), 128, 255).astype(np.uint8)
    return out


def build_animal_pbr_2x2_prompt(species: str) -> str:
    spec = SPECIES_SPECS[species]
    return (
        f"The input image is ALREADY a pre-tiled 2x2 grid containing four identical copies of the same UV texture atlas "
        f"for a {spec['desc']}. "
        f"Transform EACH quadrant STRICTLY IN PLACE at exact 1:1 pixel coordinates (DO NOT zoom, DO NOT crop, DO NOT shift, "
        f"DO NOT rotate, DO NOT rescale, ZERO borders, ZERO dividing lines, ZERO text labels). Every UV island silhouette, "
        f"eye, nostril, mouth, gill, horn, hoof, fin, and pelt boundary MUST remain at the EXACT same (x, y) pixel coordinate "
        f"inside its quadrant as in the input image:\n"
        f"- TOP-LEFT quadrant: De-lit flat-lit BaseColor ALBEDO (remove baked directional sunlight, specular glare, and heavy "
        f"baked dark under-belly/cast shadows while preserving authentic natural pigments, subtle mottling, scars, eyes, nostrils, "
        f"gills, horns, hooves, and UV gutter padding at exact 1:1 pixel positions).\n"
        f"- TOP-RIGHT quadrant: Camera-space SURFACE NORMAL map (+X right: R=(1-nx)/2, +Y up: G=(1+ny)/2, +Z toward camera: "
        f"B=(1+nz)/2; neutral flat surface is #8080FF) aligned 1:1 pixel-for-pixel to the input quadrant, capturing {spec['normal_detail']}.\n"
        f"- BOTTOM-LEFT quadrant: Grayscale relative micro-HEIGHT / DEPTH map (#FFFFFF = highest raised wool locks, hair ridges, "
        f"dermal bumps, or horn rings; #000000 = deepest recessed crevices, gill slits, pores, eye/mouth seams, or scars; neutral "
        f"#808080 in UV gutter background) aligned 1:1 to the input quadrant.\n"
        f"- BOTTOM-RIGHT quadrant: Grayscale PBR ROUGHNESS map aligned 1:1 to the input quadrant, encoding {spec['roughness_detail']}."
    )


def _edge_bleed_rgb(rgb_u8: np.ndarray, mask: np.ndarray) -> np.ndarray:
    """Dilate foreground RGB pixels into empty UV gutter background via nearest-pixel EDT."""
    if mask.all() or not mask.any():
        return rgb_u8
    _, idx = distance_transform_edt(~mask, return_indices=True)
    bled = rgb_u8[idx[0], idx[1]]
    return np.where(mask[..., None], rgb_u8, bled)


def _edge_bleed_gray(gray_u8: np.ndarray, mask: np.ndarray) -> np.ndarray:
    if mask.all() or not mask.any():
        return gray_u8
    _, idx = distance_transform_edt(~mask, return_indices=True)
    bled = gray_u8[idx[0], idx[1]]
    return np.where(mask, gray_u8, bled)


def export_sea_mesh_uv_data(species: str) -> dict:
    """Dump exact vertices (stride 9), uvs (stride 2), and indices from JS mesh builders."""
    if species == "dolphin":
        js = (
            "import {createDolphinMesh} from './js/dolphin-mesh.js';"
            "const m=createDolphinMesh();"
            "process.stdout.write(JSON.stringify({v:Array.from(m.vertices),u:Array.from(m.uvs),i:Array.from(m.indices)}));"
        )
    elif species == "shark":
        js = (
            "import {createMarineMesh} from './js/marine-mesh.js';"
            "const m=createMarineMesh('shark');"
            "process.stdout.write(JSON.stringify({v:Array.from(m.vertices),u:Array.from(m.uvs),i:Array.from(m.indices)}));"
        )
    else:
        raise ValueError(f"Not a procedural sea species: {species}")
    proc = subprocess.run(
        ["node", "--input-type=module", "-e", js],
        cwd=str(WATERWORLD_ROOT),
        check=True,
        capture_output=True,
        text=True,
    )
    return json.loads(proc.stdout)


def rasterize_sea_uv_guide(species: str, out_dir: Path, *, size: int = 1024) -> tuple[Path, Path]:
    """Rasterize an exact 1024x1024 UV guide pelt + binary coverage mask directly from mesh UVs."""
    out_dir.mkdir(parents=True, exist_ok=True)
    guide_path = out_dir / f"sea-{species}-uv-guide.png"
    mask_path = out_dir / f"sea-{species}-uv-mask.png"

    data = export_sea_mesh_uv_data(species)
    verts = np.asarray(data["v"], dtype=np.float32).reshape(-1, 9)
    uvs = np.asarray(data["u"], dtype=np.float32).reshape(-1, 2)
    tris = np.asarray(data["i"], dtype=np.int32).reshape(-1, 3)

    # Convert linear mesh vertex RGB to sRGB [0..1] with natural contrast for pelagic countershading.
    lin_col = np.clip(verts[:, 6:9], 0.0, 1.0)
    srgb_col = np.where(
        lin_col <= 0.0031308,
        lin_col * 12.92,
        1.055 * np.power(np.maximum(lin_col, 1e-6), 1.0 / 2.4) - 0.055,
    )
    # Lift shark belly slightly toward crisp natural chalk-white countershading while preserving slate dorsal back.
    if species == "shark":
        lum = 0.2126 * srgb_col[:, 0] + 0.7152 * srgb_col[:, 1] + 0.0722 * srgb_col[:, 2]
        belly_boost = np.clip((lum - 0.44) / 0.16, 0.0, 1.0)[:, None]
        srgb_col = np.clip(srgb_col + belly_boost * np.array([0.19, 0.18, 0.16], dtype=np.float32), 0.0, 0.96)

    px = uvs[:, 0] * (size - 1)
    py = uvs[:, 1] * (size - 1)

    img = np.zeros((size, size, 3), dtype=np.float32)
    covered = np.zeros((size, size), dtype=bool)
    # Paint body & fins first, then small dark anatomical feature triangles (eyes, mouth, 5 gill slits) on top!
    tri_lum = np.mean(lin_col[tris], axis=(1, 2))
    order = np.argsort(-tri_lum)  # lighter body/fins first, darkest eyes/gills/mouth last

    for ti in order:
        i0, i1, i2 = int(tris[ti, 0]), int(tris[ti, 1]), int(tris[ti, 2])
        x0, y0 = float(px[i0]), float(py[i0])
        x1, y1 = float(px[i1]), float(py[i1])
        x2, y2 = float(px[i2]), float(py[i2])

        area = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0)
        if abs(area) < 1e-4:
            continue

        min_x = max(0, int(np.floor(min(x0, x1, x2))))
        max_x = min(size - 1, int(np.ceil(max(x0, x1, x2))))
        min_y = max(0, int(np.floor(min(y0, y1, y2))))
        max_y = min(size - 1, int(np.ceil(max(y0, y1, y2))))
        if max_x < min_x or max_y < min_y:
            continue

        xs = np.arange(min_x, max_x + 1, dtype=np.float32)[None, :]
        ys = np.arange(min_y, max_y + 1, dtype=np.float32)[:, None]

        w0 = ((x1 - xs) * (y2 - ys) - (x2 - xs) * (y1 - ys)) / area
        w1 = ((x2 - xs) * (y0 - ys) - (x0 - xs) * (y2 - ys)) / area
        w2 = 1.0 - w0 - w1
        eps = -1e-3
        inside = (w0 >= eps) & (w1 >= eps) & (w2 >= eps)
        if not np.any(inside):
            continue

        c0, c1, c2 = srgb_col[i0], srgb_col[i1], srgb_col[i2]
        w0c = np.clip(w0, 0.0, 1.0)[..., None]
        w1c = np.clip(w1, 0.0, 1.0)[..., None]
        w2c = np.clip(w2, 0.0, 1.0)[..., None]
        wsum = np.maximum(w0c + w1c + w2c, 1e-6)
        col = (w0c * c0 + w1c * c1 + w2c * c2) / wsum

        sub_img = img[min_y : max_y + 1, min_x : max_x + 1]
        sub_cov = covered[min_y : max_y + 1, min_x : max_x + 1]
        sub_img[inside] = col[inside]
        sub_cov[inside] = True

    rgb_u8 = np.clip(np.round(img * 255.0), 0, 255).astype(np.uint8)
    # Dilate island mask by 2 px for the Stage A visual guide outline, but save the exact un-dilated
    # `covered` triangle mask so Stage B post-processing can erode 4 px inward and bleed pure interior
    # skin across island boundaries + gutters (eliminating any NB3 polygon-rim bevel artifacts).
    mask_dil = binary_dilation(covered, iterations=2)
    bled_rgb = _edge_bleed_rgb(rgb_u8, covered)
    guide_rgb = np.where(mask_dil[..., None], bled_rgb, np.clip(bled_rgb.astype(np.float32) * 0.72, 0, 255).astype(np.uint8))

    Image.fromarray(guide_rgb, mode="RGB").save(guide_path, format="PNG")
    Image.fromarray((covered.astype(np.uint8) * 255), mode="L").save(mask_path, format="PNG")
    return guide_path, mask_path


def measure_registration(ref_rgb: np.ndarray, cand_rgb: np.ndarray) -> dict:
    """Measure pixel shift (dx, dy) via FFT phase correlation and luminance Pearson r."""
    a = ref_rgb.astype(np.float32)
    b = cand_rgb.astype(np.float32)
    if a.shape[:2] != b.shape[:2]:
        b = np.asarray(Image.fromarray(cand_rgb).resize((a.shape[1], a.shape[0]), Image.Resampling.LANCZOS), dtype=np.float32)
    la = 0.2126 * a[..., 0] + 0.7152 * a[..., 1] + 0.0722 * a[..., 2]
    lb = 0.2126 * b[..., 0] + 0.7152 * b[..., 1] + 0.0722 * b[..., 2]

    # Pearson correlation on luminance
    la0 = la - la.mean()
    lb0 = lb - lb.mean()
    denom = float(np.sqrt(np.sum(la0 * la0) * np.sum(lb0 * lb0)))
    pearson = float(np.sum(la0 * lb0) / max(denom, 1e-6))

    # FFT phase correlation for sub-grid translation shift
    fa = np.fft.rfft2(la0)
    fb = np.fft.rfft2(lb0)
    cross = fa * np.conj(fb)
    cross /= np.maximum(np.abs(cross), 1e-6)
    corr = np.fft.irfft2(cross, s=la.shape)
    py, px = np.unravel_index(np.argmax(corr), corr.shape)
    h, w = la.shape
    dy = int(py if py <= h // 2 else py - h)
    dx = int(px if px <= w // 2 else px - w)
    return {"dx": dx, "dy": dy, "pearsonLuma": round(pearson, 4)}


def decode_animal_pbr_sheet(
    sheet_img: Image.Image,
    species: str,
    *,
    size: int = 1024,
    uv_mask: np.ndarray | None = None,
) -> dict[str, np.ndarray]:
    """Decode a 2x2 Nano Banana 3 sheet into locked OpenGL PBR maps (albedo, normal, height, roughness, detail)."""
    spec = SPECIES_SPECS[species]
    q_alb, q_nrm, q_hgt, q_rgh = split_grid_sheet(sheet_img.convert("RGB"), cols=2, rows=2)

    albedo = np.asarray(q_alb.resize((size, size), Image.Resampling.LANCZOS), dtype=np.uint8)
    # Gemini Nano Banana 3 emits direct OpenGL tangent normals (+X right, +Y up, +Z out) even when the
    # prompt mentions camera-space coordinates — empirically verified via corr(nx, -dh/dx) > 0 and
    # corr(ny, +dh/dy) > 0 across all six animal masters, so preserve R and G without inversion.
    normal = convert_camera_normal_to_opengl(
        np.asarray(q_nrm.resize((size, size), Image.Resampling.LANCZOS), dtype=np.uint8),
        invert_r=False,
        invert_g=False,
        xy_scale=float(spec["normal_xy_scale"]),
        z_floor=float(spec["normal_z_floor"]),
    )
    height = clean_depth_map(
        np.asarray(q_hgt.convert("L").resize((size, size), Image.Resampling.LANCZOS), dtype=np.uint8)
    )
    r_lo, r_hi = spec["rough_range"]
    rough_raw = np.asarray(q_rgh.convert("L").resize((size, size), Image.Resampling.LANCZOS), dtype=np.float32) / 255.0
    rough = np.clip(np.round(np.clip(rough_raw, r_lo, r_hi) * 255.0), 0, 255).astype(np.uint8)

    if uv_mask is not None:
        m = uv_mask
        if m.shape != (size, size):
            m = np.asarray(
                Image.fromarray((m.astype(np.uint8) * 255), mode="L").resize((size, size), Image.Resampling.NEAREST)
            ) > 127
        # Erode inward to strip any polygon-outline bevel normal or dark gutter rim before nearest-pixel EDT
        # dilation fills both the boundary rim and outer UV gutters cleanly.
        erode_alb = max(2, int(round(5 * size / 1024)))
        erode_nrm = max(3, int(round(8 * size / 1024)))
        m_alb = binary_erosion(m, iterations=erode_alb)
        m_nrm = binary_erosion(m, iterations=erode_nrm)
        bleed_alb = m_alb if m_alb.any() else m
        bleed_nrm = m_nrm if m_nrm.any() else m
        v_split = 0.56 if species == "dolphin" else 0.50
        normal = _neutralize_fin_macro_tilt(normal, bleed_nrm, v_split=v_split, sigma=max(8.0, 26.0 * size / 1024.0))
        albedo = _edge_bleed_rgb(albedo, bleed_alb)
        normal = _edge_bleed_rgb(normal, bleed_nrm)
        rough = _edge_bleed_gray(rough, bleed_alb)
        height = _edge_bleed_gray(height, bleed_alb)

    detail = np.empty((size, size, 4), dtype=np.uint8)
    detail[..., :3] = normal
    detail[..., 3] = rough
    return {
        "albedo": albedo,
        "normal": normal,
        "height": height,
        "roughness": rough,
        "detail": detail,
    }


def process_species(
    species: str,
    *,
    cache_dir: Path,
    out_dir: Path | None = None,
    size: int = 1024,
    model: str = DEFAULT_MODEL,
    backend: str = "rest",
    dry_run: bool = False,
    guides_only: bool = False,
    install: bool = False,
    from_sheet: Path | None = None,
) -> dict:
    spec = SPECIES_SPECS[species]
    t0 = time.monotonic()
    work = out_dir if out_dir is not None else (cache_dir / "animal-masters" / species)
    work.mkdir(parents=True, exist_ok=True)

    uv_mask: np.ndarray | None = None
    orig_ref_path: Path

    if spec["kind"] == "livestock":
        src_live = ASSET_DIR / spec["albedo_file"]
        orig_backup = work / f"livestock-{species}-orig.png"
        if not orig_backup.is_file():
            # Preserve immutable copy of pre-revamp original pelt from git HEAD if available, else disk file.
            saved_git = False
            try:
                raw = subprocess.run(
                    ["git", "show", f"HEAD:assets/animal-continuum/{spec['albedo_file']}"],
                    cwd=str(WATERWORLD_ROOT),
                    check=True,
                    capture_output=True,
                ).stdout
                if raw:
                    from io import BytesIO
                    Image.open(BytesIO(raw)).convert("RGB").save(orig_backup, format="PNG")
                    saved_git = True
            except Exception:
                saved_git = False
            if not saved_git:
                Image.open(src_live).convert("RGB").save(orig_backup, format="PNG")
        orig_ref_path = orig_backup
        stage_b_source = orig_backup
        delit_path = work / f"livestock-{species}-delit.png"
        if from_sheet is not None:
            stage_a_res = {"status": "skipped_for_from_sheet"}
        else:
            req_a = NanoBananaRequest(
                prompt=build_livestock_delight_prompt(species),
                input_paths=(orig_backup,),
                model=model,
                aspect_ratio="1:1",
                image_size="2K",
                thinking_level="high",
            )
            stage_a_res = run_nano_banana(req_a, delit_path, cache_dir=cache_dir, backend=backend, dry_run=dry_run)
    else:
        guide_path, mask_path = rasterize_sea_uv_guide(species, work, size=size)
        orig_ref_path = guide_path
        uv_mask = np.asarray(Image.open(mask_path).convert("L"), dtype=np.uint8) > 127
        if guides_only:
            return {
                "species": species,
                "status": "guide_only",
                "guidePath": str(guide_path),
                "maskPath": str(mask_path),
            }
        stage_a_path = work / f"sea-{species}-stage-a.png"
        if from_sheet is not None:
            stage_a_res = {"status": "skipped_for_from_sheet"}
            stage_b_source = guide_path
        else:
            req_a = NanoBananaRequest(
                prompt=spec["stage_a_prompt"],
                input_paths=(guide_path,),
                model=model,
                aspect_ratio="1:1",
                image_size="2K",
                thinking_level="high",
            )
            stage_a_res = run_nano_banana(req_a, stage_a_path, cache_dir=cache_dir, backend=backend, dry_run=dry_run)
            if dry_run:
                return {
                    "species": species,
                    "kind": "sea",
                    "status": "dry_run",
                    "stageA": stage_a_res,
                    "guidePath": str(guide_path),
                }
            stage_b_source = stage_a_path

    if guides_only:
        return {"species": species, "status": "guide_only", "origPath": str(orig_ref_path)}

    pretiled_path = build_pretiled_2x2_input(stage_b_source, work / f"{species}_input_2x2.png", quadrant_size=1024)
    sheet_path = work / f"{species}_nb3_2x2.png"
    req_b = NanoBananaRequest(
        prompt=build_animal_pbr_2x2_prompt(species),
        input_paths=(pretiled_path,),
        model=model,
        aspect_ratio="1:1",
        image_size="2K",
        thinking_level="high",
    )
    stage_b_res = run_nano_banana(
        req_b,
        sheet_path,
        cache_dir=cache_dir,
        backend=backend,
        dry_run=dry_run,
        from_image=from_sheet,
    )
    if dry_run:
        return {
            "species": species,
            "kind": spec["kind"],
            "status": "dry_run",
            "stageA": stage_a_res,
            "stageB": stage_b_res,
        }

    maps = decode_animal_pbr_sheet(Image.open(sheet_path), species, size=size, uv_mask=uv_mask)
    # For livestock, use the dedicated Stage A 2K flat-lit de-lighting pass as the crisp BaseColor albedo
    # (verified 1:1 locked against orig), paired with the Stage B pre-tiled 2x2 tangent normal & roughness.
    if spec["kind"] == "livestock" and from_sheet is None:
        delit_path = work / f"livestock-{species}-delit.png"
        if delit_path.is_file():
            delit_im = Image.open(delit_path).convert("RGB").resize((size, size), Image.Resampling.LANCZOS)
            delit_arr = np.asarray(delit_im, dtype=np.uint8)
            delit_reg = measure_registration(np.asarray(Image.open(orig_ref_path).convert("RGB"), dtype=np.uint8), delit_arr)
            if abs(delit_reg["dx"]) <= 2 and abs(delit_reg["dy"]) <= 2:
                maps["albedo"] = delit_arr
    for ch in ("albedo", "normal", "height", "roughness", "detail"):
        arr = maps[ch]
        mode = "RGBA" if (arr.ndim == 3 and arr.shape[2] == 4) else ("RGB" if arr.ndim == 3 else "L")
        Image.fromarray(arr, mode=mode).save(work / f"{species}_{ch}.png", format="PNG")

    ref_rgb = np.asarray(Image.open(stage_b_source).convert("RGB"), dtype=np.uint8)
    reg = measure_registration(ref_rgb, maps["albedo"])

    installed: dict[str, dict] = {}
    if install:
        ASSET_DIR.mkdir(parents=True, exist_ok=True)
        alb_dst = ASSET_DIR / spec["albedo_file"]
        det_dst = ASSET_DIR / spec["detail_file"]
        Image.fromarray(maps["albedo"], mode="RGB").save(alb_dst, format="JPEG", quality=91, optimize=True, subsampling=0)
        Image.fromarray(maps["detail"], mode="RGBA").save(det_dst, format="WEBP", quality=92, alpha_quality=96, method=6)
        installed = {
            "albedo": {"path": str(alb_dst), "bytes": alb_dst.stat().st_size},
            "detail": {"path": str(det_dst), "bytes": det_dst.stat().st_size},
        }

    nrm_z_min = int(maps["normal"][..., 2].min())
    rgh_mean = round(float(maps["roughness"].mean()) / 255.0, 3)
    summary = {
        "species": species,
        "kind": spec["kind"],
        "size": size,
        "registration": reg,
        "normalZMin": nrm_z_min,
        "roughnessMean": rgh_mean,
        "installed": installed,
        "stageA": stage_a_res,
        "stageB": stage_b_res,
        "elapsedSec": round(time.monotonic() - t0, 2),
        "workDir": str(work),
        "origRefPath": str(orig_ref_path),
    }
    (work / f"{species}_manifest.json").write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")
    return summary


def build_contact_sheet(results: list[dict], out_path: Path, *, thumb: int = 384) -> Path:
    """Render a clean labeled visual review contact sheet (Old Albedo | De-lit Albedo | Normal | Roughness)."""
    ordered = [r for sp in ALL_SPECIES for r in results if r["species"] == sp]
    if not ordered:
        raise ValueError("No completed species to include in contact sheet")

    cols = 4
    pad = 14
    header_h = 46
    row_label_w = 276
    w = row_label_w + cols * thumb + (cols + 1) * pad
    h = header_h + len(ordered) * (thumb + pad) + pad

    sheet = Image.new("RGB", (w, h), (22, 24, 28))
    draw = ImageDraw.Draw(sheet)
    try:
        font_hdr = ImageFont.truetype("/System/Library/Fonts/Helvetica.ttc", 20)
        font_lbl = ImageFont.truetype("/System/Library/Fonts/Helvetica.ttc", 18)
        font_sub = ImageFont.truetype("/System/Library/Fonts/Helvetica.ttc", 14)
    except Exception:
        font_hdr = font_lbl = font_sub = ImageFont.load_default()

    col_titles = [
        "Old Albedo / UV Guide",
        "NB3 De-lit Albedo",
        "OpenGL Tangent Normal",
        "Linear Roughness",
    ]
    for ci, title in enumerate(col_titles):
        cx = row_label_w + pad + ci * (thumb + pad) + 6
        draw.text((cx, 12), title, fill=(235, 238, 244), font=font_hdr)

    for ri, res in enumerate(ordered):
        sp = res["species"]
        spec = SPECIES_SPECS[sp]
        work = Path(res["workDir"])
        y = header_h + ri * (thumb + pad)

        old_im = Image.open(res["origRefPath"]).convert("RGB").resize((thumb, thumb), Image.Resampling.LANCZOS)
        alb_im = Image.open(work / f"{sp}_albedo.png").convert("RGB").resize((thumb, thumb), Image.Resampling.LANCZOS)
        nrm_im = Image.open(work / f"{sp}_normal.png").convert("RGB").resize((thumb, thumb), Image.Resampling.LANCZOS)
        rgh_im = Image.open(work / f"{sp}_roughness.png").convert("RGB").resize((thumb, thumb), Image.Resampling.LANCZOS)

        reg = res.get("registration", {})
        draw.text((14, y + 18), spec["label"], fill=(240, 242, 248), font=font_lbl)
        draw.text((14, y + 48), f"kind: {spec['kind']}", fill=(165, 175, 192), font=font_sub)
        draw.text((14, y + 70), f"shift: ({reg.get('dx', 0)}, {reg.get('dy', 0)}) px", fill=(140, 215, 160), font=font_sub)
        draw.text((14, y + 92), f"luma r: {reg.get('pearsonLuma', 0)}", fill=(140, 215, 160), font=font_sub)
        draw.text((14, y + 114), f"rough mean: {res.get('roughnessMean', 0)}", fill=(185, 195, 210), font=font_sub)
        if res.get("installed"):
            alb_kb = res["installed"]["albedo"]["bytes"] / 1024.0
            det_kb = res["installed"]["detail"]["bytes"] / 1024.0
            draw.text((14, y + 136), f"alb: {alb_kb:.0f} KB", fill=(165, 175, 192), font=font_sub)
            draw.text((14, y + 158), f"det: {det_kb:.0f} KB", fill=(165, 175, 192), font=font_sub)

        for ci, im in enumerate((old_im, alb_im, nrm_im, rgh_im)):
            cx = row_label_w + pad + ci * (thumb + pad)
            sheet.paste(im, (cx, y))

    out_path = Path(out_path)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(out_path, format="PNG")
    return out_path


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument(
        "--species",
        default=",".join(ALL_SPECIES),
        help="Comma-separated species subset (default: sheep,cattle,swine,horse,dolphin,shark)",
    )
    ap.add_argument("--size", type=int, default=1024, help="Output texture size (default: 1024)")
    ap.add_argument("--model", default=DEFAULT_MODEL)
    ap.add_argument("--backend", default="rest", choices=("auto", "sdk", "rest", "cli"))
    ap.add_argument("--cache-dir", type=Path, default=None)
    ap.add_argument("--out", type=Path, default=None, help="Optional single-species output directory")
    ap.add_argument("--workers", type=int, default=3)
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--guides-only", action="store_true", help="Only render dolphin/shark UV guides")
    ap.add_argument("--from-sheet", type=Path, default=None, help="Replay a pre-generated 2x2 PBR sheet PNG (single species)")
    ap.add_argument("--install", action="store_true", help="Write final textures into assets/animal-continuum/")
    ap.add_argument("--contact-out", type=Path, default=None, help="Write Before|After|Normal|Roughness contact sheet PNG")
    args = ap.parse_args(argv)

    species_list = [s.strip() for s in args.species.split(",") if s.strip()]
    for s in species_list:
        if s not in SPECIES_SPECS:
            ap.error(f"Unknown species {s!r}; expected one of {', '.join(ALL_SPECIES)}")
    if args.from_sheet is not None and len(species_list) != 1:
        ap.error("--from-sheet requires a single --species")

    load_env_key_if_needed()
    cache_dir = resolve_cache_dir(args.cache_dir)

    results: list[dict] = []
    if len(species_list) == 1 or args.dry_run or args.guides_only or args.workers <= 1:
        for sp in species_list:
            results.append(
                process_species(
                    sp,
                    cache_dir=cache_dir,
                    out_dir=args.out,
                    size=args.size,
                    model=args.model,
                    backend=args.backend,
                    dry_run=args.dry_run,
                    guides_only=args.guides_only,
                    install=args.install,
                    from_sheet=args.from_sheet,
                )
            )
    else:
        with ThreadPoolExecutor(max_workers=min(args.workers, len(species_list))) as ex:
            futs = {
                ex.submit(
                    process_species,
                    sp,
                    cache_dir=cache_dir,
                    out_dir=None,
                    size=args.size,
                    model=args.model,
                    backend=args.backend,
                    dry_run=False,
                    guides_only=False,
                    install=args.install,
                    from_sheet=None,
                ): sp
                for sp in species_list
            }
            for fut in as_completed(futs):
                results.append(fut.result())

    # Sort deterministically in ALL_SPECIES order
    order_map = {sp: i for i, sp in enumerate(ALL_SPECIES)}
    results.sort(key=lambda r: order_map.get(r["species"], 99))

    contact_saved = None
    if args.contact_out is not None and not args.dry_run and not args.guides_only:
        contact_saved = str(build_contact_sheet(results, args.contact_out))

    print(json.dumps({"results": results, "contactSheet": contact_saved}, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
