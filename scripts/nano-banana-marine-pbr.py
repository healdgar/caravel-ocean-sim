#!/usr/bin/env python3
# Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
"""Offline Gemini Nano Banana 3 (`gemini-nano-banana-3`) PBR baker for underwater marine flora.

Reads the 8 canonical underwater species from `/Users/alexwall/dev/forestmodeler/gardenplans/material_provenance.py`
(`MARINE_TEXTURE_PROVENANCE`: staghorn_coral, table_coral, brain_coral, sea_fan, giant_kelp, bull_oarweed,
bladderwrack, turtle_seagrass), and runs two deterministic cached Nano Banana 3 stages per species:

  Stage 1: Generate a 2K lossless PNG flat-lit seamless macro specimen master into
           `forestmodeler/assets/materials/ai_source/<species>_raw.png`.
  Stage 2: Pre-tile the master into a 2x2 grid and run Nano Banana 3 strictly in-place at 1:1
           pixel registration to extract de-lit ALBEDO, true 3D geometric SURFACE NORMAL,
           relative HEIGHT / BACKLIT TRANSLUCENCY, and physical PBR ROUGHNESS.

Writes:
  - Forestmodeler 6-channel + translucency PBR library:
      `forestmodeler/assets/materials/textures/<species>/surface_{albedo,normal,roughness,height,ao,specular,translucency}.png`
  - Forestmodeler provenance manifest:
      `forestmodeler/assets/materials/marine_texture_provenance.json`
  - Waterworld GPU 2D tile-grid PBR atlases (2048x1024 = 4x2 grid of 512x512 tiles, <= 2048 px on every axis):
      `waterworld/assets/marine-flora/marine-albedo.webp` (RGB = de-lit sRGB albedo, A = translucency/thickness)
      `waterworld/assets/marine-flora/marine-detail.webp` (RGB = OpenGL tangent normal, A = PBR roughness)
"""
from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
import hashlib
import json
from pathlib import Path
import sys
import tempfile

import numpy as np
from PIL import Image

WATERWORLD = Path(__file__).resolve().parents[1]
FORESTMODELER = Path("/Users/alexwall/dev/forestmodeler")

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(FORESTMODELER))

from gardenplans.material_provenance import MARINE_TEXTURE_PROVENANCE, MarineTextureRecord
from nano_banana_pbr import (
    DEFAULT_MODEL,
    NanoBananaRequest,
    build_pretiled_2x2_input,
    clean_depth_map,
    convert_camera_normal_to_opengl,
    derive_ao_and_specular_from_pbr,
    make_seamless_tile,
    run_nano_banana,
    split_grid_sheet,
)

# Canonical atlas layer order (0..8) matching js/marine-flora.js MARINE_FLORA_TYPES!
MARINE_SPECIES_ORDER: tuple[str, ...] = (
    "staghorn_coral",
    "table_coral",
    "brain_coral",
    "sea_fan",
    "giant_kelp",
    "bull_oarweed",
    "bladderwrack",
    "turtle_seagrass",
    "knotted_wrack",
)

TILE_SIZE = 512
GRID_COLS = 3
GRID_ROWS = 3


def build_marine_pbr_sheet_prompt(rec: MarineTextureRecord) -> str:
    """In-place 2x2 Nano Banana 3 shader-sheet extraction prompt tailored to coral vs macroalgae."""
    is_coral = rec.surface_kind == "coral"
    bl_spec = (
        "- BOTTOM-LEFT quadrant: Grayscale relative DEPTH / HEIGHT map in place of physical 3D coral relief "
        "(white #FFFFFF = raised ridges, tubular corallite rims, septa crests; black #000000 = deep recessed polyp valleys and calice pores)."
        if is_coral
        else "- BOTTOM-LEFT quadrant: Grayscale BACKLIT TRANSLUCENCY / LAMINA THICKNESS map in place "
        "(bright #D8D8D8..#F5F5F5 = thin translucent kelp/seaweed/seagrass lamina that glows with transmitted underwater sunlight; "
        "darker #353535..#686868 = thicker opaque veins, midribs, or dense mucilage ridges)."
    )
    br_spec = (
        "- BOTTOM-RIGHT quadrant: Grayscale PBR ROUGHNESS map in place "
        "(chalky porous calcified aragonite coral = light gray #B8B8B8..#E8E8E8; smoother living polyp tissue rims = medium gray #787878..#A8A8A8)."
        if is_coral
        else "- BOTTOM-RIGHT quadrant: Grayscale PBR ROUGHNESS map in place "
        "(slick wet mucilage-coated kelp/seaweed cuticle = dark gray #383838..#686868; rougher matte veins/epiphytes = medium-light gray #989898..#C8C8C8)."
    )
    return (
        f"The input image is ALREADY a pre-tiled 2x2 grid containing four identical copies of the same underwater marine "
        f"surface texture for {rec.species_name} ({rec.species_key}). Transform EACH quadrant STRICTLY IN PLACE at exact "
        f"1:1 pixel coordinates (DO NOT zoom, DO NOT crop, DO NOT shift, DO NOT rescale, ZERO margins, ZERO dividing lines, "
        f"ZERO text labels). Every corallite pore, brain-coral ridge, kelp wrinkle, or seagrass vein MUST stay at the EXACT "
        f"same (x, y) pixel position inside its quadrant as in the input:\n"
        f"- TOP-LEFT quadrant: De-lit flat-lit {rec.surface_kind} ALBEDO in place (remove all directional highlights and cast shadows; preserve true natural living marine pigments).\n"
        f"- TOP-RIGHT quadrant: True geometric camera-space SURFACE NORMAL map in place (+X right: R=(1-nx)/2, +Y up: G=(1+ny)/2, "
        f"+Z toward viewer: B=(1+nz)/2; flat surface is #8080FF). Represent ONLY true 3D physical relief ({rec.pbr_notes}); ignore flat color speckles.\n"
        f"{bl_spec}\n"
        f"{br_spec}"
    )


def _bake_one_species(
    key: str,
    *,
    fm_root: Path,
    size: int = TILE_SIZE,
    model: str = DEFAULT_MODEL,
    backend: str = "auto",
    dry_run: bool = False,
) -> dict:
    rec = MARINE_TEXTURE_PROVENANCE[key]
    raw_path = fm_root / rec.source_image
    raw_path.parent.mkdir(parents=True, exist_ok=True)
    tex_dir = fm_root / rec.textures_dir
    tex_dir.mkdir(parents=True, exist_ok=True)

    # Stage 1: Photorealistic flat-lit 2K lossless PNG macro master
    if raw_path.is_file() and raw_path.stat().st_size > 16384:
        stage1_meta = {
            "status": "existing",
            "outPath": str(raw_path),
            "sha256": hashlib.sha256(raw_path.read_bytes()).hexdigest(),
        }
    else:
        req1 = NanoBananaRequest(
            prompt=rec.master_prompt,
            input_paths=(),
            model=model,
            image_size="2K",
            aspect_ratio="1:1",
            thinking_level="high",
        )
        stage1_meta = run_nano_banana(req1, raw_path, backend=backend, dry_run=dry_run)

    if dry_run:
        return {"species": key, "stage1": stage1_meta, "status": "dry_run"}

    # Stage 2: Pixel-aligned 2x2 PBR shader-sheet extraction in-place
    with tempfile.TemporaryDirectory(prefix=f"nb3-marine-{key}-") as td:
        td_path = Path(td)
        pretiled = td_path / f"{key}_pretiled_2x2.png"
        build_pretiled_2x2_input(raw_path, pretiled, quadrant_size=1024)
        sheet_out = td_path / f"{key}_pbr_2x2.png"
        req2 = NanoBananaRequest(
            prompt=build_marine_pbr_sheet_prompt(rec),
            input_paths=(pretiled,),
            model=model,
            image_size="2K",
            aspect_ratio="1:1",
            thinking_level="high",
        )
        stage2_meta = run_nano_banana(req2, sheet_out, backend=backend, dry_run=False)

        sheet_im = Image.open(sheet_out).convert("RGB")
        cells = split_grid_sheet(sheet_im, 2, 2)
        raw_alb, raw_nrm, raw_bl, raw_rgh = cells

        # Convert camera-space normal -> OpenGL tangent space (+X right, +Y up, +Z out)
        is_coral = rec.surface_kind == "coral"
        nrm_gl = convert_camera_normal_to_opengl(
            np.asarray(raw_nrm, dtype=np.uint8),
            invert_r=True,
            invert_g=False,
            xy_scale=1.18 if is_coral else 0.95,
            z_floor=0.45 if is_coral else 0.65,
        )
        bl_clean = clean_depth_map(np.asarray(raw_bl.convert("L"), dtype=np.uint8), discontinuity_threshold=0.14)
        rgh_arr = np.asarray(raw_rgh.convert("L"), dtype=np.uint8)

        # Enforce strict periodic seamless tiling across all 4 edges!
        alb_tile = make_seamless_tile(raw_alb, size=size, is_normal=False, delight_strength=0.45, border_blend=0.14)
        nrm_tile = make_seamless_tile(Image.fromarray(nrm_gl, mode="RGB"), size=size, is_normal=True, delight_strength=0.0, border_blend=0.14)
        bl_tile = make_seamless_tile(Image.fromarray(bl_clean, mode="L"), size=size, is_normal=False, delight_strength=0.20, border_blend=0.14)
        rgh_tile = make_seamless_tile(Image.fromarray(rgh_arr, mode="L"), size=size, is_normal=False, delight_strength=0.15, border_blend=0.14)

        # Clamp physical roughness ranges so corals stay matte-porous and kelp/seaweed stay wet-glossy
        rgh_f = rgh_tile.astype(np.float32) / 255.0
        if is_coral:
            rgh_f = np.clip(0.58 + rgh_f * 0.36, 0.56, 0.96)
        else:
            rgh_f = np.clip(0.22 + rgh_f * 0.42, 0.18, 0.72)
        rgh_tile = np.clip(np.round(rgh_f * 255.0), 0, 255).astype(np.uint8)

        # Derive height, AO, specular, and translucency channels cleanly
        height_tile = bl_tile if is_coral else (255 - bl_tile)
        ao_tile, spec_tile = derive_ao_and_specular_from_pbr(
            height_tile,
            rgh_tile,
            ao_floor=0.48 if is_coral else 0.68,
            spec_high=0.28 if is_coral else 0.52,
        )
        if rec.has_translucency:
            trans_f = np.clip(bl_tile.astype(np.float32) / 255.0, 0.12, 0.96)
            if rec.species_key == "sea_fan":
                trans_f = trans_f * 0.35
            trans_tile = np.clip(np.round(trans_f * 255.0), 0, 255).astype(np.uint8)
        else:
            # Opaque calcified coral encodes crevice height/AO gently in alpha (translucency=0 in shader via flag/alpha)
            trans_tile = np.full((size, size), 12, dtype=np.uint8)

        # Save all 7 Forestmodeler canonical PBR maps
        Image.fromarray(alb_tile, mode="RGB").save(tex_dir / "surface_albedo.png", format="PNG")
        Image.fromarray(nrm_tile, mode="RGB").save(tex_dir / "surface_normal.png", format="PNG")
        Image.fromarray(rgh_tile, mode="L").save(tex_dir / "surface_roughness.png", format="PNG")
        Image.fromarray(height_tile, mode="L").save(tex_dir / "surface_height.png", format="PNG")
        Image.fromarray(ao_tile, mode="L").save(tex_dir / "surface_ao.png", format="PNG")
        Image.fromarray(spec_tile, mode="L").save(tex_dir / "surface_specular.png", format="PNG")
        Image.fromarray(trans_tile, mode="L").save(tex_dir / "surface_translucency.png", format="PNG")

        return {
            "species": key,
            "speciesName": rec.species_name,
            "surfaceKind": rec.surface_kind,
            "model": model,
            "stage1": stage1_meta,
            "stage2": stage2_meta,
            "albedoSha256": hashlib.sha256((tex_dir / "surface_albedo.png").read_bytes()).hexdigest(),
            "normalSha256": hashlib.sha256((tex_dir / "surface_normal.png").read_bytes()).hexdigest(),
            "roughnessSha256": hashlib.sha256((tex_dir / "surface_roughness.png").read_bytes()).hexdigest(),
            "translucencySha256": hashlib.sha256((tex_dir / "surface_translucency.png").read_bytes()).hexdigest(),
        }


def pack_waterworld_marine_atlases(fm_root: Path, out_dir: Path, size: int = TILE_SIZE) -> None:
    """Pack all 8 marine species into two 2048x1024 (4x2) WebP PBR tile-grid atlases."""
    out_dir.mkdir(parents=True, exist_ok=True)
    alb_grid = np.zeros((GRID_ROWS * size, GRID_COLS * size, 4), dtype=np.uint8)
    det_grid = np.zeros((GRID_ROWS * size, GRID_COLS * size, 4), dtype=np.uint8)
    det_grid[..., 0] = 128
    det_grid[..., 1] = 128
    det_grid[..., 2] = 255
    det_grid[..., 3] = 192

    for idx, key in enumerate(MARINE_SPECIES_ORDER):
        tex_dir = fm_root / MARINE_TEXTURE_PROVENANCE[key].textures_dir
        alb = np.asarray(Image.open(tex_dir / "surface_albedo.png").convert("RGB").resize((size, size), Image.Resampling.LANCZOS), dtype=np.uint8)
        tr = np.asarray(Image.open(tex_dir / "surface_translucency.png").convert("L").resize((size, size), Image.Resampling.LANCZOS), dtype=np.uint8)
        nrm = np.asarray(Image.open(tex_dir / "surface_normal.png").convert("RGB").resize((size, size), Image.Resampling.LANCZOS), dtype=np.uint8)
        rgh = np.asarray(Image.open(tex_dir / "surface_roughness.png").convert("L").resize((size, size), Image.Resampling.LANCZOS), dtype=np.uint8)

        r, c = divmod(idx, GRID_COLS)
        y0, y1 = r * size, (r + 1) * size
        x0, x1 = c * size, (c + 1) * size
        # Encode translucency & roughness in [128..255] so lossy WebP's alpha-weighted RGB quantizer
        # NEVER degrades coral RGB or kelp normals; marineSurfaceInit unpacks (a - 128/255) * (255/127) on GPU.
        alb_grid[y0:y1, x0:x1, :3] = alb
        alb_grid[y0:y1, x0:x1, 3] = np.clip(128 + np.round(tr.astype(np.float32) * (127.0 / 255.0)), 128, 255).astype(np.uint8)
        det_grid[y0:y1, x0:x1, :3] = nrm
        det_grid[y0:y1, x0:x1, 3] = np.clip(128 + np.round(rgh.astype(np.float32) * (127.0 / 255.0)), 128, 255).astype(np.uint8)

    alb_path = out_dir / "marine-albedo.webp"
    det_path = out_dir / "marine-detail.webp"
    Image.fromarray(alb_grid, mode="RGBA").save(alb_path, "WEBP", quality=92, method=6, exact=True)
    Image.fromarray(det_grid, mode="RGBA").save(det_path, "WEBP", quality=94, method=6, exact=True)
    print(f"wrote {alb_path.relative_to(WATERWORLD)}  {alb_grid.shape[1]}x{alb_grid.shape[0]}  {alb_path.stat().st_size / 1024:.1f} KB", flush=True)
    print(f"wrote {det_path.relative_to(WATERWORLD)}  {det_grid.shape[1]}x{det_grid.shape[0]}  {det_path.stat().st_size / 1024:.1f} KB", flush=True)


def main() -> None:
    ap = argparse.ArgumentParser(description="Bake 2K Nano Banana 3 marine flora PBR maps for Forestmodeler & Waterworld.")
    ap.add_argument("--forestmodeler", type=Path, default=FORESTMODELER)
    ap.add_argument("--out", type=Path, default=WATERWORLD / "assets" / "marine-flora")
    ap.add_argument("--species", nargs="*", default=list(MARINE_SPECIES_ORDER))
    ap.add_argument("--size", type=int, default=TILE_SIZE)
    ap.add_argument("--workers", type=int, default=4)
    ap.add_argument("--backend", default="auto")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--pack-only", action="store_true")
    args = ap.parse_args()

    fm_root = args.forestmodeler.resolve()
    if not args.pack_only:
        results: dict[str, dict] = {}
        with ThreadPoolExecutor(max_workers=max(1, args.workers)) as pool:
            futs = {
                pool.submit(
                    _bake_one_species,
                    key,
                    fm_root=fm_root,
                    size=args.size,
                    backend=args.backend,
                    dry_run=args.dry_run,
                ): key
                for key in args.species
            }
            for fut in as_completed(futs):
                key = futs[fut]
                meta = fut.result()
                results[key] = meta
                st = meta.get("stage2", {}).get("status", meta.get("status", "ok"))
                print(f"  [{key:16s}] {st}", flush=True)

        if not args.dry_run:
            prov_path = fm_root / "assets" / "materials" / "marine_texture_provenance.json"
            existing = json.loads(prov_path.read_text()) if prov_path.is_file() else {}
            for k in MARINE_SPECIES_ORDER:
                if k in results:
                    existing[k] = results[k]
            prov_path.write_text(json.dumps(existing, indent=2) + "\n")
            print(f"wrote {prov_path}", flush=True)

    if not args.dry_run:
        pack_waterworld_marine_atlases(fm_root, args.out, size=args.size)


if __name__ == "__main__":
    main()
