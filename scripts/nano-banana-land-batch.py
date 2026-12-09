#!/usr/bin/env python3
# Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
"""Batch 2K lossless Gemini Nano Banana 3 PBR+POM revamp for Waterworld's 9 architectural materials.

Runs a 2-stage cached offline photogrammetry pipeline for all 9 kinds (`kind10`..`kind18`) in
`assets/ports/1550/land-materials-pbr.png`, respecting every exact orientation, color-calibration,
and Pillar 3 POM contract in `js/wgsl/terrain.js`:

  Stage A: Generate a 2K seamless, flat-overcast, straight-down orthographic photorealistic
           1550 surface reference matching the exact course orientation & scale of `terrain.js`
           (reusing `../forestmodeler/assets/materials/ai_source/birch_bark_raw.jpg` for Kind 17).
  Stage B: Pre-tile Stage A into an exact 2x2 grid `[src | src] / [src | src]` and extract
           pixel-locked 1024x1024 lossless PNG de-lit Albedo, OpenGL tangent Normal, Relative
           Height (POM), Roughness, and Cavity AO in ONE `gemini-nano-banana-3` call.

All full-resolution 1024x1024 masters and raw 2K sheets are cached under `.cache/nano-banana-3/land-masters/`
(gitignored), and the 4x4 Lanczos-supersampled 18-layer 256x4608 RGBA atlas is packed directly into
`assets/ports/1550/land-materials-pbr.png` (preserving iOS Safari's <=8192 px canvas limit).

Usage:
  python3 scripts/nano-banana-land-batch.py --dry-run
  python3 scripts/nano-banana-land-batch.py --workers 3 --update-atlas
  python3 scripts/nano-banana-land-batch.py --kinds 11,13,16 --update-atlas
"""
from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
import importlib.util
import json
from pathlib import Path
import sys
import time

import numpy as np
from PIL import Image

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
    derive_ao_and_specular_from_pbr,
    make_seamless_tile,
    run_nano_banana,
    split_grid_sheet,
)

# Load pack helper from nano-banana-land-pbr.py cleanly (hyphenated filename).
_land_spec = importlib.util.spec_from_file_location("nb3_land_pbr", SCRIPTS_DIR / "nano-banana-land-pbr.py")
_land_mod = importlib.util.module_from_spec(_land_spec)
sys.modules["nb3_land_pbr"] = _land_mod
_land_spec.loader.exec_module(_land_mod)

MASTERS_DIR = DEFAULT_CACHE_DIR / "land-masters"
DEFAULT_ATLAS_PATH = WATERWORLD_ROOT / "assets" / "ports" / "1550" / "land-materials-pbr.png"
FORESTMODELER_BIRCH = Path("/Users/alexwall/dev/forestmodeler/assets/materials/ai_source/birch_bark_raw.jpg")

# Exact per-kind 1550 historical prompts tuned to `js/wgsl/terrain.js` scale, orientation & shader modulation.
KIND_SPECS: dict[int, dict] = {
    10: {
        "name": "kind10_iberian_timber",
        "desc": "16th-century hand-hewn Iberian oak & weathered cedar horizontal wall/wharf timber planks",
        "stage_a_prompt": (
            "Flat-lit, shadowless, overcast straight-down orthographic seamless tileable photorealistic PBR albedo texture "
            "filling the entire square frame (zero perspective, zero vignette, zero border). Four horizontal courses of "
            "hand-hewn 16th-century Iberian weathered oak and pitch-pine timber planks running strictly left-to-right "
            "(horizontal wood grain and plank seams), with staggered vertical butt joints, subtle wrought-iron peg marks, "
            "fine weathered splits, and warm natural medium-brown aged oak tones. Strictly tileable seamlessly across all four edges."
        ),
        "normal_xy_scale": 0.95,
        "ao_floor": 0.48,
        "height_in_ao": 0.20,
    },
    11: {
        "name": "kind11_pedra_lioz_ashlar",
        "desc": "1550 Lisbon Pedra Lioz pale cream limestone ashlar masonry blocks with recessed lime mortar joints",
        "stage_a_prompt": (
            "Flat-lit, shadowless, overcast straight-down orthographic seamless tileable photorealistic PBR albedo texture "
            "filling the entire square frame (zero perspective, zero vignette, zero border). Four horizontal running-bond "
            "courses (2 to 3 stones wide per course) of dressed 1550 Lisbon Pedra Lioz pale warm cream-buff limestone "
            "ashlar masonry blocks, with fine hand-chiseled mason tooling marks, slight fossil limestone veining, subtle "
            "beveled stone arrises, and crisp recessed pale sandy-grey lime mortar joints. Strictly tileable seamlessly across all four edges."
        ),
        "normal_xy_scale": 1.05,
        "ao_floor": 0.24,
        # Pillar 3 (`js/wgsl/terrain.js:1157-1164`) reads Kind 11 odd-layer `.a` as close-range ashlar POM height + mortar AO!
        "height_in_ao": 0.65,
    },
    12: {
        "name": "kind12_limewash_stucco",
        "desc": "1550 coastal Portuguese hand-troweled pale warm limewash plaster stucco over rubble wall",
        "stage_a_prompt": (
            "Flat-lit, shadowless, overcast straight-down orthographic seamless tileable photorealistic PBR albedo texture "
            "filling the entire square frame (zero perspective, zero vignette, zero border). Hand-troweled 16th-century "
            "Portuguese coastal limewash stucco plaster in a uniform pale warm off-white ivory cream tone (high luminance, "
            "low contrast so it can be tinted cleanly per building). Fine sandy mineral lime plaster pores, gentle subtle "
            "trowel sweeps, tiny hairline weathering micro-crazing, NO dark blotches and NO visible bricks. Strictly tileable seamlessly across all four edges."
        ),
        "normal_xy_scale": 0.72,
        "ao_floor": 0.72,
        "height_in_ao": 0.15,
    },
    13: {
        "name": "kind13_terracotta_telha",
        "desc": "1550 Iberian curved terracotta barrel roof tiles (telha) running strictly top-to-bottom ridge to eave",
        "stage_a_prompt": (
            "Flat-lit, shadowless, overcast straight-down orthographic seamless tileable photorealistic PBR albedo texture "
            "filling the entire square frame (zero perspective, zero vignette, zero border). Six vertical columns by four "
            "overlapping horizontal rows of 16th-century Iberian curved half-round terracotta barrel roof tiles (telha) "
            "running strictly top-to-bottom down the slope, with natural earthy sun-baked clay sienna, dusty buff-terracotta, "
            "and muted weathered ochre firing variation, subtle fine pale-grey roof lichen flecks, and crisp dark recessed "
            "overlaps between tile courses. Strictly tileable seamlessly across all four edges."
        ),
        "normal_xy_scale": 1.05,
        "ao_floor": 0.36,
        "height_in_ao": 0.45,
    },
    14: {
        "name": "kind14_leaded_casement",
        "desc": "16th-century dark antique crown-glass leaded diamond casement window panes",
        "stage_a_prompt": (
            "Flat-lit, shadowless, straight-down orthographic photorealistic texture filling the entire square frame "
            "(zero perspective, zero outer stone border). A 2x2 grid of 16th-century dark antique hand-blown crown-glass "
            "leaded diamond-quarry window panes separated by dark charcoal-grey oxidized lead cames, looking into a dim "
            "deep shadowed interior (deep smoky slate-blue-charcoal glass with subtle blown-glass concentric ripples and "
            "faint aged dust in the corners of the diamond quarries). Crisp 2x2 symmetry aligned to center u=0.5 and v=0.5."
        ),
        "normal_xy_scale": 0.85,
        "ao_floor": 0.55,
        "height_in_ao": 0.25,
        "seamless": False,  # Window UV is [0..1] per pane, not tiled!
    },
    15: {
        "name": "kind15_palm_thatch",
        "desc": "layered sun-dried woven palm-frond and reed roof thatch courses running top-to-bottom",
        "stage_a_prompt": (
            "Flat-lit, shadowless, overcast straight-down orthographic seamless tileable photorealistic PBR albedo texture "
            "filling the entire square frame (zero perspective, zero vignette, zero border). Five overlapping horizontal "
            "courses of dense sun-dried 16th-century woven palm-frond and bundled reed roof thatch with individual dry "
            "golden-tan, weathered straw, and warm umber fibrous stalks running strictly vertically top-to-bottom down "
            "the roof slope and distinct shadowed horizontal course overlap steps. Strictly tileable seamlessly across all four edges."
        ),
        "normal_xy_scale": 0.95,
        "ao_floor": 0.42,
        "height_in_ao": 0.35,
        "course_aligned": True,
    },
    16: {
        "name": "kind16_calcada_cobble",
        "desc": "1550 Lisbon calçada portuguesa tightly fitted hand-set limestone and granite cobblestones",
        "stage_a_prompt": (
            "Flat-lit, shadowless, overcast straight-down orthographic seamless tileable photorealistic PBR albedo texture "
            "filling the entire square frame (zero perspective, zero vignette, zero border). Dense, tightly hand-fitted "
            "16th-century Portuguese calçada and empedrado granite and pale grey-warm limestone cobblestones (roughly "
            "8 to 9 irregular rounded-square setts across the tile width, close tight joints with minimal gaps, NOT polka dots), "
            "smooth foot-worn stone tops with subtle natural granite mineral variation and fine recessed dusty sandy-grey "
            "mortar joints. Strictly tileable seamlessly across all four edges."
        ),
        "normal_xy_scale": 1.00,
        "ao_floor": 0.34,
        "height_in_ao": 0.50,
    },
    17: {
        "name": "kind17_birch_bark",
        "desc": "natural paper birch bark sheathing with horizontal lenticels and peeling papery plates",
        "reuse_source": FORESTMODELER_BIRCH if FORESTMODELER_BIRCH.is_file() else None,
        "stage_a_prompt": (
            "Flat-lit, shadowless, overcast straight-down orthographic seamless tileable photorealistic PBR albedo texture "
            "filling the entire square frame. Natural white-cream paper birch bark sheathing with dark horizontal lenticel "
            "dashes, subtle warm buff-orange inner bark peeks, and crisp papery peeling horizontal bark edges. Strictly tileable seamlessly across all four edges."
        ),
        "normal_xy_scale": 0.85,
        "ao_floor": 0.58,
        "height_in_ao": 0.20,
    },
    18: {
        "name": "kind18_ordnance_iron",
        "desc": "16th-century sand-cast naval ordnance iron and hand-forged dark wrought harbor iron",
        "stage_a_prompt": (
            "Flat-lit, shadowless, overcast straight-down orthographic seamless tileable photorealistic PBR albedo texture "
            "filling the entire square frame (zero perspective, zero vignette, zero border). 16th-century sand-cast naval "
            "ordnance iron and hand-forged wrought iron surface: dark charcoal-gunmetal magnetite mill scale with subtle "
            "hammer-peened shallow dimples, fine sand-casting micro-pitting, slight warm bronze-umber weathered oxide "
            "patina in recesses, and muted satin-dark forged iron flats. Strictly tileable seamlessly across all four edges."
        ),
        "normal_xy_scale": 0.85,
        "ao_floor": 0.52,
        "height_in_ao": 0.25,
    },
}


def process_one_kind(
    kind: int,
    *,
    model: str = DEFAULT_MODEL,
    backend: str = "rest",
    dry_run: bool = False,
) -> dict:
    spec = KIND_SPECS[kind]
    name = spec["name"]
    out_dir = MASTERS_DIR / name
    out_dir.mkdir(parents=True, exist_ok=True)
    seamless = spec.get("seamless", True)

    t0 = time.monotonic()
    # Stage A: obtain photoreal 1K/2K source reference
    reuse = spec.get("reuse_source")
    if reuse is not None and Path(reuse).is_file():
        ref_path = Path(reuse)
        stage_a_res = {"status": "reused_source", "outPath": str(ref_path)}
    else:
        ref_path = out_dir / f"{name}_stageA_ref.png"
        req_a = NanoBananaRequest(
            prompt=spec["stage_a_prompt"],
            input_paths=(),
            model=model,
            aspect_ratio="1:1",
            image_size="2K",
            thinking_level="high",
        )
        stage_a_res = run_nano_banana(req_a, ref_path, backend=backend, dry_run=dry_run)

    if dry_run:
        return {"kind": kind, "name": name, "stageA": stage_a_res}

    # Stage B: pre-tile Stage A into 2x2 [src|src]/[src|src] and extract locked 1024x1024 PBR maps in one call
    pretiled_path = build_pretiled_2x2_input(ref_path, out_dir / f"{name}_input_2x2.png", quadrant_size=1024)
    sheet_path = out_dir / f"{name}_nb3_2x2.png"
    req_b = NanoBananaRequest(
        prompt=_land_mod.build_land_pbr_prompt(spec["desc"], seamless_hint=seamless),
        input_paths=(pretiled_path,),
        model=model,
        aspect_ratio="1:1",
        image_size="2K",
        thinking_level="high",
    )
    stage_b_res = run_nano_banana(req_b, sheet_path, backend=backend, dry_run=False)

    # Decode at full 1024x1024 master resolution
    sh = Image.open(sheet_path).convert("RGB")
    q_alb, q_nrm, q_hgt, q_rgh = split_grid_sheet(sh, 2, 2)
    master_sz = 1024
    alb = np.asarray(q_alb.resize((master_sz, master_sz), Image.Resampling.LANCZOS), dtype=np.uint8)
    nrm = convert_camera_normal_to_opengl(
        np.asarray(q_nrm.resize((master_sz, master_sz), Image.Resampling.LANCZOS), dtype=np.uint8),
        invert_r=True,
        invert_g=False,
        xy_scale=float(spec["normal_xy_scale"]),
        z_floor=0.28,
    )
    hgt = clean_depth_map(
        np.asarray(q_hgt.convert("L").resize((master_sz, master_sz), Image.Resampling.LANCZOS), dtype=np.uint8)
    )
    rgh = np.asarray(q_rgh.convert("L").resize((master_sz, master_sz), Image.Resampling.LANCZOS), dtype=np.uint8)

    if seamless:
        # Subtle border wrap blend (0.08) preserves crisp interior stones/planks while guaranteeing periodic continuity.
        ca = bool(spec.get("course_aligned", False))
        alb = make_seamless_tile(alb, size=master_sz, border_blend=0.08, delight_strength=0.25, is_normal=False, course_aligned=ca)
        nrm = make_seamless_tile(nrm, size=master_sz, border_blend=0.08, is_normal=True, course_aligned=ca)
        hgt = make_seamless_tile(hgt, size=master_sz, border_blend=0.08, is_normal=False, course_aligned=ca)
        rgh = make_seamless_tile(rgh, size=master_sz, border_blend=0.08, is_normal=False, course_aligned=ca)

    cav_ao, spec_map = derive_ao_and_specular_from_pbr(hgt, rgh, ao_floor=float(spec["ao_floor"]))
    # Blend relative height into odd-layer `.a` for strong recessed joint AO (and Pillar 3 Kind 11 ashlar POM!).
    w_h = float(spec["height_in_ao"])
    h_shaped = np.clip(float(spec["ao_floor"]) + (1.0 - float(spec["ao_floor"])) * (hgt.astype(np.float32) / 255.0), 0.0, 1.0)
    ao_combined = np.clip(
        np.round(((1.0 - w_h) * (cav_ao.astype(np.float32) / 255.0) + w_h * h_shaped) * 255.0),
        0,
        255,
    ).astype(np.uint8)

    maps = {
        "albedo": alb,
        "normal": nrm,
        "height": hgt,
        "roughness": rgh,
        "ao": ao_combined,
        "specular": spec_map,
    }
    for ch, arr in maps.items():
        Image.fromarray(arr, mode="RGB" if arr.ndim == 3 else "L").save(out_dir / f"{name}_{ch}.png", format="PNG")

    # Cross-quadrant registration diagnostic against Stage A input
    ref_g = np.asarray(Image.open(ref_path).convert("L").resize((master_sz, master_sz), Image.Resampling.LANCZOS), dtype=np.float32)
    alb_g = np.asarray(q_alb.convert("L").resize((master_sz, master_sz), Image.Resampling.LANCZOS), dtype=np.float32)
    corr = float(np.corrcoef(ref_g.ravel(), alb_g.ravel())[0, 1])

    elapsed = round(time.monotonic() - t0, 1)
    print(f"[kind {kind} {name}] done in {elapsed}s (stageA={stage_a_res['status']}, stageB={stage_b_res['status']}, corr={corr:.3f})", flush=True)
    return {
        "kind": kind,
        "name": name,
        "elapsedS": elapsed,
        "corr": round(corr, 4),
        "stageA": stage_a_res,
        "stageB": stage_b_res,
        "maps": maps,
    }


def render_contact_sheet(atlas_path: Path, out_png: Path) -> None:
    atlas = np.asarray(Image.open(atlas_path).convert("RGBA"), dtype=np.uint8)
    sz = 256
    grid = Image.new("RGB", (sz * 4, sz * 9))
    for m in range(9):
        even = atlas[(2 * m) * sz : (2 * m + 1) * sz]
        odd = atlas[(2 * m + 1) * sz : (2 * m + 2) * sz]
        grid.paste(Image.fromarray(even[..., :3], "RGB"), (0, m * sz))
        grid.paste(Image.fromarray(odd[..., :3], "RGB"), (sz, m * sz))
        grid.paste(Image.fromarray(even[..., 3], "L").convert("RGB"), (2 * sz, m * sz))
        grid.paste(Image.fromarray(odd[..., 3], "L").convert("RGB"), (3 * sz, m * sz))
    out_png.parent.mkdir(parents=True, exist_ok=True)
    grid.resize((sz * 2, sz * 9 // 2), Image.Resampling.LANCZOS).save(out_png, format="PNG")


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--kinds", default="10,11,12,13,14,15,16,17,18", help="Comma-separated kind IDs (default: 10..18)")
    ap.add_argument("--workers", type=int, default=3, help="Parallel API workers (default: 3)")
    ap.add_argument("--model", default=DEFAULT_MODEL)
    ap.add_argument("--backend", default="rest", choices=("auto", "sdk", "rest", "cli"))
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--update-atlas", action="store_true", help="Pack all completed kinds into land-materials-pbr.png")
    ap.add_argument("--atlas-path", type=Path, default=DEFAULT_ATLAS_PATH)
    ap.add_argument("--contact-out", type=Path, default=None, help="Optional contact sheet PNG path")
    args = ap.parse_args(argv)

    kinds = [int(x.strip()) for x in args.kinds.split(",") if x.strip()]
    results: dict[int, dict] = {}
    with ThreadPoolExecutor(max_workers=max(1, args.workers)) as pool:
        futs = {
            pool.submit(process_one_kind, k, model=args.model, backend=args.backend, dry_run=args.dry_run): k
            for k in kinds
        }
        for fut in as_completed(futs):
            k = futs[fut]
            results[k] = fut.result()

    if args.dry_run:
        print(json.dumps({k: results[k] for k in sorted(results)}, indent=2))
        return 0

    if args.update_atlas:
        for k in sorted(results):
            _land_mod.pack_kind_into_land_atlas(args.atlas_path, k, results[k]["maps"])
        print(f"Packed {len(results)} kinds into {args.atlas_path}", flush=True)

    if args.contact_out is not None and args.atlas_path.is_file():
        render_contact_sheet(args.atlas_path, args.contact_out)
        print(f"Wrote contact sheet -> {args.contact_out}", flush=True)

    summary = {
        k: {
            "name": results[k]["name"],
            "elapsedS": results[k]["elapsedS"],
            "corr": results[k]["corr"],
            "stageA": results[k]["stageA"]["status"],
            "stageB": results[k]["stageB"]["status"],
        }
        for k in sorted(results)
    }
    MASTERS_DIR.mkdir(parents=True, exist_ok=True)
    (MASTERS_DIR / "batch_summary.json").write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(summary, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
