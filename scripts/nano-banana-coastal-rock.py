#!/usr/bin/env python3
# Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
"""Offline Gemini Nano Banana 3 (`gemini-nano-banana-3`) PBR baker for global coastal bedrock.

Generates 4 real-world photographic seamless coastal bedrock materials (512x512 tiles packed into
two 1024x1024 2x2 WebP atlases for hardware texture_2d_array sampling in TERRAIN_LAND and
boulder-continuum):

  Tile 0 (layers 0,1): Glaciated Striated Coastal Gneiss & Schist (Pemaquid Point ME, Lewisian Scotland)
  Tile 1 (layers 2,3): Weathered Pink-Grey Coastal Granite (Acadia ME, Halifax, Rio)
  Tile 2 (layers 4,5): Cretaceous White Chalk & Flint Cliff Stone (Dover, Normandy)
  Tile 3 (layers 6,7): Dark Fractured Coastal Basalt & Layered Sea-Cliff Rock (Iceland, Skye, Saba, Fundy)

Outputs:
  assets/coastal-rock/coastal-rock-albedo.webp  (1024x1024 2x2: RGB=sRGB de-lit albedo, A=roughness in [128..255])
  assets/coastal-rock/coastal-rock-detail.webp  (1024x1024 2x2: RGB=OpenGL tangent normal, A=crevice AO in [128..255])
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
sys.path.insert(0, str(Path(__file__).resolve().parent))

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

TILE_SIZE = 512
GRID_COLS = 2
GRID_ROWS = 2

ROCK_SPECS: tuple[dict[str, str], ...] = (
    {
        "key": "striated_gneiss",
        "name": "Glaciated Coastal Metamorphic Gneiss and Schist (Pemaquid Point Maine / Scottish Hebrides)",
        "master_prompt": (
            "Orthographic top-down flat-lit overcast geological photograph of real glacially scoured coastal "
            "metamorphic gneiss and dark schist bedrock at Pemaquid Point Maine and the Scottish Hebrides, "
            "covering roughly a 3 meter by 3 meter natural rock slab. Authentic weathered dark blue-charcoal "
            "and steel-slate metamorphic rock with organically folded swirling metamorphic foliation, broken "
            "angular fractured stone ledges, natural irregular weathered cream and salmon-pink granite pegmatite "
            "veins, rough crystalline mineral grain, frost cracks, and natural jagged crevices. Completely natural "
            "geological stone texture — NO artificial ruler-straight lines, NO synthetic stripes, NO grids, NO water "
            "puddles, NO moss, NO grass, NO shadows, NO directional sunlight, uniform diffuse overcast studio lighting, "
            "filling the entire frame edge to edge as a seamless photorealistic rock surface."
        ),
        "pbr_notes": (
            "natural angular rock ledge steps, deep fractured joint crevices, folded metamorphic mineral grain, "
            "spalled crystal facets, and rough glacially scoured stone pits"
        ),
        "rough_range": (0.58, 0.94),
        "normal_scale": 1.25,
    },
    {
        "key": "coastal_granite",
        "name": "Weathered Pink-Grey Coastal Granite (Acadia Cadillac Mountain / North Atlantic)",
        "master_prompt": (
            "Orthographic top-down flat-lit overcast geological photograph of real weathered coastal pink-grey "
            "granite bedrock from Acadia National Park Maine, covering roughly a 3 meter by 3 meter rock surface. "
            "Coarse interlocking crystals of dusty rose-pink potassium feldspar, pale grey quartz, and speckled dark "
            "biotite mica, cut by natural organic angular joint fractures, stepped exfoliation cracks, rough weathered "
            "mineral pits, and subtle ochre iron staining inside hairline fissures. Completely natural geological granite "
            "— NO artificial straight stripes, NO grids, NO moss, NO plants, NO cast shadows, uniform diffuse overcast "
            "lighting, filling the entire frame edge to edge as a seamless photorealistic rock surface."
        ),
        "pbr_notes": (
            "coarse crystalline granite texture, jagged exfoliation fractures, stepped joint edges, and weathered pits"
        ),
        "rough_range": (0.62, 0.95),
        "normal_scale": 1.18,
    },
    {
        "key": "white_chalk",
        "name": "Cretaceous White Chalk and Flint Cliff Rock (White Cliffs of Dover)",
        "master_prompt": (
            "Orthographic straight-on flat-lit overcast geological photograph of real Cretaceous white chalk cliff "
            "rock from the White Cliffs of Dover, covering roughly a 3 meter by 3 meter rock face. Bright creamy "
            "off-white and pale limestone-grey fractured chalk blocks with weathered flaky spalling planes, irregular "
            "embedded dark charcoal-grey flint nodules, rough powdery chalk crevices, and subtle pale buff weathering "
            "stains. Completely natural geological chalk cliff stone — NO bricks, NO masonry, NO plants, NO cast shadows, "
            "uniform diffuse overcast lighting, filling the entire frame edge to edge as a seamless photorealistic rock surface."
        ),
        "pbr_notes": (
            "flaky fractured chalk cleavage planes, protruding smooth dark flint nodules, pitted crevices, and stepped bedding ledges"
        ),
        "rough_range": (0.72, 0.97),
        "normal_scale": 1.15,
    },
    {
        "key": "coastal_basalt",
        "name": "Dark Fractured Coastal Basalt and Sea-Cliff Rock (Iceland / Skye / Volcanic Coasts)",
        "master_prompt": (
            "Orthographic top-down flat-lit overcast geological photograph of real weathered dark coastal volcanic "
            "basalt and layered dark cliff stone from Scotland and Iceland, covering roughly a 3 meter by 3 meter rock "
            "surface. Dense charcoal-grey and cool dark slate basalt with crisp irregular polygonal cooling fractures, "
            "angular fractured stone facets, pitted vesicular micro-texture, subtle warm mineral dust in deep cracks, "
            "and rough weathered edges. Completely natural geological rock — NO artificial patterns, NO moss, NO water, "
            "NO cast shadows, uniform diffuse overcast lighting, filling the entire frame edge to edge as a seamless "
            "photorealistic rock surface."
        ),
        "pbr_notes": (
            "sharp angular basalt fracture facets, deep polygonal cooling cracks, pitted volcanic micro-relief, and stepped ledges"
        ),
        "rough_range": (0.55, 0.92),
        "normal_scale": 1.28,
    },
)


def build_rock_pbr_sheet_prompt(spec: dict) -> str:
    return (
        f"The input image is ALREADY a pre-tiled 2x2 grid containing four identical copies of the same natural coastal "
        f"bedrock surface for {spec['name']}. Transform EACH quadrant STRICTLY IN PLACE at exact 1:1 pixel coordinates "
        f"(DO NOT zoom, DO NOT crop, DO NOT shift, DO NOT rescale, ZERO margins, ZERO dividing lines, ZERO text labels). "
        f"Every rock fracture, mineral vein, ledge edge, and pit MUST stay at the EXACT same (x, y) pixel position "
        f"inside its quadrant as in the input:\n"
        f"- TOP-LEFT quadrant: De-lit flat-lit rock ALBEDO in place (remove any cast shadows and specular glare; "
        f"preserve authentic natural geological mineral colors and subtle fissure staining).\n"
        f"- TOP-RIGHT quadrant: True geometric camera-space SURFACE NORMAL map in place (+X right: R=(1-nx)/2, "
        f"+Y up: G=(1+ny)/2, +Z toward viewer: B=(1+nz)/2; flat surface is #8080FF). Represent ONLY true 3D physical "
        f"stone relief ({spec['pbr_notes']}); ignore flat color mottling.\n"
        f"- BOTTOM-LEFT quadrant: Grayscale relative DEPTH / HEIGHT map in place of physical 3D rock relief "
        f"(white #FFFFFF = raised intact stone faces and crystal ridges; black #000000 = deep fracture crevices, "
        f"joint fissures, and recessed pits).\n"
        f"- BOTTOM-RIGHT quadrant: Grayscale PBR ROUGHNESS map in place "
        f"(rough matte fractured/powdery mineral stone = light gray #B8B8B8..#E8E8E8; smoother glacially polished "
        f"quartz/flint faces = medium gray #686868..#989898)."
    )


def _bake_one_rock(spec: dict, *, cache_dir: Path, model: str, backend: str) -> dict:
    key = spec["key"]
    raw_path = cache_dir / f"{key}_raw.png"
    tile_dir = cache_dir / key
    tile_dir.mkdir(parents=True, exist_ok=True)

    if raw_path.is_file() and raw_path.stat().st_size > 16384:
        stage1 = {"status": "existing", "outPath": str(raw_path)}
    else:
        req1 = NanoBananaRequest(
            prompt=spec["master_prompt"],
            input_paths=(),
            model=model,
            image_size="2K",
            aspect_ratio="1:1",
            thinking_level="high",
        )
        stage1 = run_nano_banana(req1, raw_path, backend=backend, dry_run=False)

    with tempfile.TemporaryDirectory(prefix=f"nb3-rock-{key}-") as td:
        td_path = Path(td)
        pretiled = td_path / f"{key}_2x2.png"
        build_pretiled_2x2_input(raw_path, pretiled, quadrant_size=1024)
        sheet_out = td_path / f"{key}_pbr_2x2.png"
        req2 = NanoBananaRequest(
            prompt=build_rock_pbr_sheet_prompt(spec),
            input_paths=(pretiled,),
            model=model,
            image_size="2K",
            aspect_ratio="1:1",
            thinking_level="high",
        )
        stage2 = run_nano_banana(req2, sheet_out, backend=backend, dry_run=False)

        sheet_im = Image.open(sheet_out).convert("RGB")
        raw_alb, raw_nrm, raw_ht, raw_rgh = split_grid_sheet(sheet_im, 2, 2)

        nrm_gl = convert_camera_normal_to_opengl(
            np.asarray(raw_nrm, dtype=np.uint8),
            invert_r=True,
            invert_g=False,
            xy_scale=float(spec["normal_scale"]),
            z_floor=0.45,
        )
        ht_clean = clean_depth_map(np.asarray(raw_ht.convert("L"), dtype=np.uint8), discontinuity_threshold=0.14)
        rgh_arr = np.asarray(raw_rgh.convert("L"), dtype=np.uint8)

        alb_tile = make_seamless_tile(raw_alb, size=TILE_SIZE, is_normal=False, delight_strength=0.48, border_blend=0.15)
        nrm_tile = make_seamless_tile(Image.fromarray(nrm_gl, mode="RGB"), size=TILE_SIZE, is_normal=True, delight_strength=0.0, border_blend=0.15)
        ht_tile = make_seamless_tile(Image.fromarray(ht_clean, mode="L"), size=TILE_SIZE, is_normal=False, delight_strength=0.22, border_blend=0.15)
        rgh_tile = make_seamless_tile(Image.fromarray(rgh_arr, mode="L"), size=TILE_SIZE, is_normal=False, delight_strength=0.15, border_blend=0.15)

        r_lo, r_hi = spec["rough_range"]
        rgh_f = np.clip(r_lo + (rgh_tile.astype(np.float32) / 255.0) * (r_hi - r_lo), r_lo, r_hi)
        rgh_tile = np.clip(np.round(rgh_f * 255.0), 0, 255).astype(np.uint8)

        ao_tile, _ = derive_ao_and_specular_from_pbr(ht_tile, rgh_tile, ao_floor=0.38, spec_high=0.24)

        Image.fromarray(alb_tile, mode="RGB").save(tile_dir / "albedo.png", format="PNG")
        Image.fromarray(nrm_tile, mode="RGB").save(tile_dir / "normal.png", format="PNG")
        Image.fromarray(rgh_tile, mode="L").save(tile_dir / "roughness.png", format="PNG")
        Image.fromarray(ao_tile, mode="L").save(tile_dir / "ao.png", format="PNG")

    return {"key": key, "stage1": stage1, "stage2": stage2}


def pack_atlases(cache_dir: Path, out_dir: Path) -> None:
    out_dir.mkdir(parents=True, exist_ok=True)
    alb_grid = np.zeros((GRID_ROWS * TILE_SIZE, GRID_COLS * TILE_SIZE, 4), dtype=np.uint8)
    det_grid = np.zeros((GRID_ROWS * TILE_SIZE, GRID_COLS * TILE_SIZE, 4), dtype=np.uint8)
    det_grid[..., 0] = 128
    det_grid[..., 1] = 128
    det_grid[..., 2] = 255
    det_grid[..., 3] = 255

    for idx, spec in enumerate(ROCK_SPECS):
        td = cache_dir / spec["key"]
        alb = np.asarray(Image.open(td / "albedo.png").convert("RGB").resize((TILE_SIZE, TILE_SIZE), Image.Resampling.LANCZOS), dtype=np.uint8)
        rgh = np.asarray(Image.open(td / "roughness.png").convert("L").resize((TILE_SIZE, TILE_SIZE), Image.Resampling.LANCZOS), dtype=np.uint8)
        nrm = np.asarray(Image.open(td / "normal.png").convert("RGB").resize((TILE_SIZE, TILE_SIZE), Image.Resampling.LANCZOS), dtype=np.uint8)
        ao = np.asarray(Image.open(td / "ao.png").convert("L").resize((TILE_SIZE, TILE_SIZE), Image.Resampling.LANCZOS), dtype=np.uint8)

        r, c = divmod(idx, GRID_COLS)
        y0, y1 = r * TILE_SIZE, (r + 1) * TILE_SIZE
        x0, x1 = c * TILE_SIZE, (c + 1) * TILE_SIZE
        # Safe-alpha [128..255] keeps WebP RGB quantizer lossless-clean across Safari/WebKit & Chrome!
        alb_grid[y0:y1, x0:x1, :3] = alb
        alb_grid[y0:y1, x0:x1, 3] = np.clip(128 + np.round(rgh.astype(np.float32) * (127.0 / 255.0)), 128, 255).astype(np.uint8)
        det_grid[y0:y1, x0:x1, :3] = nrm
        det_grid[y0:y1, x0:x1, 3] = np.clip(128 + np.round(ao.astype(np.float32) * (127.0 / 255.0)), 128, 255).astype(np.uint8)

    alb_out = out_dir / "coastal-rock-albedo.webp"
    det_out = out_dir / "coastal-rock-detail.webp"
    Image.fromarray(alb_grid, mode="RGBA").save(alb_out, format="WEBP", quality=92, method=6)
    Image.fromarray(det_grid, mode="RGBA").save(det_out, format="WEBP", quality=92, method=6)
    print(f"Wrote {alb_out} ({alb_out.stat().st_size // 1024} KB) and {det_out} ({det_out.stat().st_size // 1024} KB)")


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--cache-dir", default="/Users/alexwall/.gemini/antigravity/brain/462e7af4-2172-4338-9e28-07774eef61aa/scratch/coastal-rock-pbr")
    ap.add_argument("--out-dir", default=str(WATERWORLD / "assets" / "coastal-rock"))
    ap.add_argument("--model", default=DEFAULT_MODEL)
    ap.add_argument("--backend", default="auto")
    ap.add_argument("--workers", type=int, default=4)
    args = ap.parse_args()

    cache_dir = Path(args.cache_dir)
    cache_dir.mkdir(parents=True, exist_ok=True)
    out_dir = Path(args.out_dir)

    results = []
    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        futs = {pool.submit(_bake_one_rock, spec, cache_dir=cache_dir, model=args.model, backend=args.backend): spec["key"] for spec in ROCK_SPECS}
        for fut in as_completed(futs):
            key = futs[fut]
            res = fut.result()
            print(f"[OK] {key}")
            results.append(res)

    pack_atlases(cache_dir, out_dir)
    print(json.dumps({"ok": True, "count": len(results)}, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
