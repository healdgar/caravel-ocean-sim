#!/usr/bin/env python3
# Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
"""Pipeline 2: Historical reference -> tileable PBR + POM atlas baker via Gemini Nano Banana 3.

Extracts a single pixel-aligned 2x2 shader sheet (`de-lit albedo | camera-space normal |
relative POM height | roughness`) from real 1550 architectural photography or ship material
reference art in ONE `gemini-nano-banana-3` call, converts normals to OpenGL tangent-space
(`+Y` up, `+Z` out), cleans relative height spills, makes all channels strictly seamless,
derives cavity AO, and optionally hot-swaps any material kind (10..18) directly into
Waterworld's 18-layer 256x4608 RGBA atlas (`assets/ports/1550/land-materials-pbr.png`).

Atlas layout contract (matches `scripts/artcraft-land-materials.mjs` & `js/ground-detail.js`):
  - Layer `2*m`     (even): RGB = de-lit sRGB BaseColor,  A = Roughness (linear)
  - Layer `2*m + 1` (odd):  RGB = OpenGL tangent Normal,  A = Ambient Occlusion (linear)
  for `m = kind - 10` in `0..8` (`kind10_iberian_timber` .. `kind18_ordnance_iron`).

Usage:
  python3 scripts/nano-banana-land-pbr.py --input calcada_photo.jpg --kind 16 --out out/nb3-calcada --dry-run
  python3 scripts/nano-banana-land-pbr.py --input calcada_photo.jpg --kind 16 --out out/nb3-calcada --update-atlas
  python3 scripts/nano-banana-land-pbr.py --from-sheet sheet_2x2.png --kind 16 --out out/nb3-calcada --update-atlas
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path
import sys

import numpy as np
from PIL import Image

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

WATERWORLD_ROOT = Path(__file__).resolve().parents[1]
DEFAULT_ATLAS_PATH = WATERWORLD_ROOT / "assets" / "ports" / "1550" / "land-materials-pbr.png"
ATLAS_TILE_SIZE = 256
ATLAS_MATERIAL_COUNT = 9

LAND_MATERIAL_KINDS: dict[int, tuple[str, str]] = {
    10: ("kind10_iberian_timber", "weathered 16th-century hand-hewn Iberian oak timber planking with wood grain and recessed joints"),
    11: ("kind11_pedra_lioz_ashlar", "1550 Lisbon Pedra Lioz warm pale limestone ashlar stone blocks with chiseled tooling and recessed mortar joints"),
    12: ("kind12_limewash_stucco", "troweled coastal Portuguese limewash plaster stucco over rubble masonry with subtle plaster ridges"),
    13: ("kind13_terracotta_telha", "weathered 16th-century Iberian curved terracotta barrel roof tiles (telha) with overlaps and lichen crevices"),
    14: ("kind14_leaded_casement", "1550 hand-blown crown glass leaded diamond casement window panes in dark lead cames and timber frame"),
    15: ("kind15_palm_thatch", "layered sun-dried woven palm-frond roof thatch bundles with fibrous stalks and deep overlap cavities"),
    16: ("kind16_calcada_cobble", "1550 Lisbon calçada portuguesa hand-set limestone and basalt cobblestones with recessed sandy mortar joints"),
    17: ("kind17_birch_bark", "natural weathered tree bark with horizontal lenticels, peeling papery plates, and vertical fissures"),
    18: ("kind18_ordnance_iron", "cast 16th-century naval ordnance wrought iron with hammer-forged pitting, dark mill scale, and subtle patina"),
}


def build_land_pbr_prompt(material_desc: str, *, seamless_hint: bool = True) -> str:
    tile_clause = (
        "Ensure the top-down surface pattern wraps seamlessly across all four tile borders with uniform scale and zero perspective tilt. "
        if seamless_hint
        else ""
    )
    return (
        f"The input image is ALREADY a pre-tiled 2x2 grid containing four identical copies of the same {material_desc} surface. "
        f"Transform EACH quadrant STRICTLY IN PLACE at exact 1:1 pixel coordinates (DO NOT zoom, DO NOT crop, DO NOT shift, "
        f"DO NOT rescale, ZERO borders, ZERO dividing lines, ZERO text labels). Every physical stone, joint, wood grain, and "
        f"crevice MUST stay at the EXACT same (x, y) pixel location inside its quadrant as in the input image:\n"
        f"- TOP-LEFT quadrant: De-lit flat-lit BaseColor ALBEDO (remove directional sunlight, cast shadows, and glossy glare; keep exact surface features and colors in place).\n"
        f"- TOP-RIGHT quadrant: Camera-space SURFACE NORMAL map (+X right: R=(1-nx)/2, +Y up: G=(1+ny)/2, +Z toward camera: B=(1+nz)/2; flat surface is #8080FF) aligned 1:1 pixel-for-pixel to the input quadrant.\n"
        f"- BOTTOM-LEFT quadrant: Grayscale relative DEPTH / HEIGHT map for parallax occlusion mapping (white #FFFFFF = highest raised stone/grain/ridge; black #000000 = deepest recessed mortar/crevice/groove) aligned 1:1 to the input quadrant.\n"
        f"- BOTTOM-RIGHT quadrant: Grayscale PBR ROUGHNESS map (white #FFFFFF = matte chalky mortar/plaster/bark; mid-gray #808080 = satin stone/wood; dark #202020 = smooth glazed/metallic) aligned 1:1 to the input quadrant.\n"
        f"{tile_clause}"
    )


def decode_pbr_sheet_2x2(
    sheet_img: Image.Image,
    *,
    tile_size: int = 512,
    invert_normal_r: bool = True,
    normal_xy_scale: float = 1.0,
    normal_z_floor: float = 0.25,
    make_seamless: bool = True,
    delight_strength: float = 0.35,
    ao_floor: float = 0.52,
) -> dict[str, np.ndarray]:
    """Split a 2x2 Nano Banana 3 PBR sheet into clean seamless OpenGL PBR maps."""
    q_albedo, q_normal, q_height, q_rough = split_grid_sheet(sheet_img.convert("RGB"), cols=2, rows=2)

    albedo = np.asarray(q_albedo.resize((tile_size, tile_size), Image.Resampling.LANCZOS), dtype=np.uint8)
    normal = convert_camera_normal_to_opengl(
        np.asarray(q_normal.resize((tile_size, tile_size), Image.Resampling.LANCZOS), dtype=np.uint8),
        invert_r=invert_normal_r,
        invert_g=False,
        xy_scale=normal_xy_scale,
        z_floor=normal_z_floor,
    )
    height = clean_depth_map(
        np.asarray(q_height.convert("L").resize((tile_size, tile_size), Image.Resampling.LANCZOS), dtype=np.uint8)
    )
    rough = np.asarray(q_rough.convert("L").resize((tile_size, tile_size), Image.Resampling.LANCZOS), dtype=np.uint8)

    if make_seamless:
        albedo = make_seamless_tile(albedo, size=tile_size, delight_strength=delight_strength, is_normal=False)
        normal = make_seamless_tile(normal, size=tile_size, is_normal=True)
        height = make_seamless_tile(height, size=tile_size, delight_strength=0.0, is_normal=False)
        rough = make_seamless_tile(rough, size=tile_size, delight_strength=0.0, is_normal=False)

    ao, specular = derive_ao_and_specular_from_pbr(height, rough, ao_floor=ao_floor)
    return {
        "albedo": albedo,
        "normal": normal,
        "height": height,
        "roughness": rough,
        "ao": ao,
        "specular": specular,
    }


def pack_kind_into_land_atlas(
    atlas_path: Path,
    kind: int,
    maps: dict[str, np.ndarray],
) -> Path:
    """Hot-swap one material kind (10..18) into Waterworld's 18-layer 256x4608 land-materials-pbr.png."""
    if kind not in LAND_MATERIAL_KINDS:
        raise ValueError(f"Expected kind in 10..18, got {kind}")
    m = kind - 10
    expected_w = ATLAS_TILE_SIZE
    expected_h = ATLAS_TILE_SIZE * (ATLAS_MATERIAL_COUNT * 2)

    if atlas_path.is_file():
        atlas = np.asarray(Image.open(atlas_path).convert("RGBA"), dtype=np.uint8).copy()
        if atlas.shape != (expected_h, expected_w, 4):
            raise ValueError(f"Existing atlas shape {atlas.shape} != expected ({expected_h}, {expected_w}, 4)")
    else:
        atlas = np.zeros((expected_h, expected_w, 4), dtype=np.uint8)
        atlas[..., 3] = 255

    def resize_map(arr: np.ndarray, mode: str) -> np.ndarray:
        im = Image.fromarray(arr, mode=mode)
        if im.size != (ATLAS_TILE_SIZE, ATLAS_TILE_SIZE):
            im = im.resize((ATLAS_TILE_SIZE, ATLAS_TILE_SIZE), Image.Resampling.LANCZOS)
        return np.asarray(im, dtype=np.uint8)

    alb = resize_map(maps["albedo"], "RGB")
    rgh = resize_map(maps["roughness"], "L")
    nrm = convert_camera_normal_to_opengl(resize_map(maps["normal"], "RGB"), invert_r=False, z_floor=0.20)
    ao = resize_map(maps["ao"], "L")

    y_even = (2 * m) * ATLAS_TILE_SIZE
    y_odd = (2 * m + 1) * ATLAS_TILE_SIZE
    atlas[y_even : y_even + ATLAS_TILE_SIZE, :, :3] = alb
    atlas[y_even : y_even + ATLAS_TILE_SIZE, :, 3] = rgh
    atlas[y_odd : y_odd + ATLAS_TILE_SIZE, :, :3] = nrm
    atlas[y_odd : y_odd + ATLAS_TILE_SIZE, :, 3] = ao

    atlas_path.parent.mkdir(parents=True, exist_ok=True)
    Image.fromarray(atlas, mode="RGBA").save(atlas_path, format="PNG")
    return atlas_path


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--input", type=Path, default=None, help="Source historical texture photo or reference PNG/JPG")
    ap.add_argument("--kind", type=int, choices=sorted(LAND_MATERIAL_KINDS.keys()), default=None, help="Land material kind 10..18")
    ap.add_argument("--name", default=None, help="Custom material name (when not targeting kind 10..18, e.g. caravel-oak)")
    ap.add_argument("--desc", default=None, help="Custom surface description override for prompt")
    ap.add_argument("--out", type=Path, required=True, help="Output directory for decoded PBR maps & provenance")
    ap.add_argument("--size", type=int, default=512, help="Output standalone PBR map resolution (default: 512)")
    ap.add_argument("--model", default=DEFAULT_MODEL)
    ap.add_argument("--backend", default="auto", choices=("auto", "sdk", "rest", "cli"))
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--from-sheet", type=Path, default=None, help="Replay an existing 2x2 PBR sheet PNG")
    ap.add_argument("--no-seamless", action="store_true", help="Skip periodic wrap seam blending")
    ap.add_argument("--update-atlas", action="store_true", help="Hot-swap decoded kind into assets/ports/1550/land-materials-pbr.png")
    ap.add_argument("--atlas-path", type=Path, default=DEFAULT_ATLAS_PATH)
    args = ap.parse_args(argv)

    if args.kind is None and not args.name:
        ap.error("Specify either --kind 10..18 or --name <material>")
    if args.from_sheet is None and args.input is None:
        ap.error("Specify --input <reference_image> or --from-sheet <pbr_2x2.png>")

    mat_name = LAND_MATERIAL_KINDS[args.kind][0] if args.kind is not None else args.name
    mat_desc = args.desc or (LAND_MATERIAL_KINDS[args.kind][1] if args.kind is not None else args.name)

    args.out.mkdir(parents=True, exist_ok=True)
    sheet_path = args.out / f"{mat_name}_nb3_2x2.png"
    pretiled_input = (
        build_pretiled_2x2_input(args.input, args.out / f"{mat_name}_input_2x2.png", quadrant_size=1024)
        if args.input is not None
        else None
    )
    req = NanoBananaRequest(
        prompt=build_land_pbr_prompt(mat_desc, seamless_hint=not args.no_seamless),
        input_paths=(pretiled_input,) if pretiled_input is not None else (),
        model=args.model,
        aspect_ratio="1:1",
        image_size="2K",
        thinking_level="high",
    )
    res = run_nano_banana(req, sheet_path, backend=args.backend, dry_run=args.dry_run, from_image=args.from_sheet)
    if res["status"] == "dry_run":
        print(json.dumps({"material": mat_name, **res}, indent=2))
        return 0

    maps = decode_pbr_sheet_2x2(
        Image.open(sheet_path),
        tile_size=args.size,
        make_seamless=not args.no_seamless,
    )
    saved: dict[str, str] = {}
    for ch, arr in maps.items():
        p = args.out / f"{mat_name}_{ch}.png"
        Image.fromarray(arr, mode="RGB" if arr.ndim == 3 else "L").save(p, format="PNG")
        saved[ch] = str(p)

    atlas_updated = None
    if args.update_atlas:
        if args.kind is None:
            raise SystemExit("--update-atlas requires --kind 10..18")
        atlas_updated = str(pack_kind_into_land_atlas(args.atlas_path, args.kind, maps))

    summary = {
        "material": mat_name,
        "kind": args.kind,
        "size": args.size,
        "maps": saved,
        "atlasUpdated": atlas_updated,
        "provenance": res,
    }
    (args.out / f"{mat_name}_manifest.json").write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(summary, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
