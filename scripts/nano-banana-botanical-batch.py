#!/usr/bin/env python3
# Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
"""Batch 2K lossless Gemini Nano Banana 3 PBR+thickness revamp for all 16 Forestmodeler/Waterworld species.

Processes all 37 botanical surfaces in `../forestmodeler/assets/materials/ai_source/`
(16 barks, 16 leaf cutouts, 4 fruits, 1 grapevine cane) using pre-tiled 2x2 in-place
`gemini-nano-banana-3` 2K lossless PNG extraction:
  - Writes crisp 512x512 6-channel PBR maps (`<prefix>_{albedo,normal,roughness,height,ao,specular}.png`)
    plus `foliage_thickness.png` (backlit leaf translucency) into
    `../forestmodeler/assets/materials/textures/<species>/` (upgrading all older 256px wild species to 512px).
  - Preserves exact existing leaf cutout alpha silhouettes (`--alpha-ref`) and dilates foreground RGB
    into alpha == 0 texels so GPU mipmaps have zero dark edge fringes.
  - Preserves 1024x1024 lossless masters in `.cache/nano-banana-3/botanical-masters/`.
  - Generates a Before vs. After visual contact sheet across all 16 species (barks & leaves).

Usage:
  python3 scripts/nano-banana-botanical-batch.py --dry-run
  python3 scripts/nano-banana-botanical-batch.py --workers 4 --install --contact-out out/botanical_review.png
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
FORESTMODELER_ROOT = Path("/Users/alexwall/dev/forestmodeler")
AI_SOURCE_DIR = FORESTMODELER_ROOT / "assets" / "materials" / "ai_source"
FM_TEX_DIR = FORESTMODELER_ROOT / "assets" / "materials" / "textures"

sys.path.insert(0, str(SCRIPTS_DIR))
from nano_banana_pbr import (
    DEFAULT_CACHE_DIR,
    DEFAULT_MODEL,
    NanoBananaRequest,
    build_pretiled_2x2_input,
    run_nano_banana,
)

_bot_spec = importlib.util.spec_from_file_location("nb3_bot_pbr", SCRIPTS_DIR / "nano-banana-botanical-pbr.py")
_bot = importlib.util.module_from_spec(_bot_spec)
sys.modules["nb3_bot_pbr"] = _bot
_bot_spec.loader.exec_module(_bot)

MASTERS_DIR = DEFAULT_CACHE_DIR / "botanical-masters"

SPECIES_ORDER = [
    "apple", "birch", "blueberry", "ceiba", "chestnut", "elm", "fig", "fir",
    "grapevine", "larch", "mangrove", "maple", "oak", "olive", "palm", "royal_palm",
]


def discover_jobs(only_species: set[str] | None = None) -> list[dict]:
    jobs: list[dict] = []
    for sp in SPECIES_ORDER:
        if only_species and sp not in only_species:
            continue
        bark_src = AI_SOURCE_DIR / f"{sp}_bark_raw.jpg"
        if bark_src.is_file():
            jobs.append({"species": sp, "surface": "bark", "src": bark_src, "prefix": "bark"})
        cane_src = AI_SOURCE_DIR / f"{sp}_cane_raw.jpg"
        if cane_src.is_file():
            jobs.append({"species": sp, "surface": "cane", "src": cane_src, "prefix": "cane"})
        fruit_name = "grape_fruit_raw.jpg" if sp == "grapevine" else f"{sp}_fruit_raw.jpg"
        fruit_src = AI_SOURCE_DIR / fruit_name
        if fruit_src.is_file():
            jobs.append({"species": sp, "surface": "fruit", "src": fruit_src, "prefix": "fruit"})
        leaf_src = AI_SOURCE_DIR / f"{sp}_leaf_cutout_raw.jpg"
        if leaf_src.is_file():
            jobs.append({
                "species": sp,
                "surface": "leaf",
                "src": leaf_src,
                "alpha_ref": leaf_src,
                "prefix": "foliage",
            })
    return jobs


def process_one_job(
    job: dict,
    *,
    size: int = 512,
    model: str = DEFAULT_MODEL,
    backend: str = "rest",
    dry_run: bool = False,
    install: bool = False,
) -> dict:
    sp = job["species"]
    surface = job["surface"]
    prefix = job["prefix"]
    src = job["src"]
    t0 = time.monotonic()

    work = MASTERS_DIR / sp / prefix
    work.mkdir(parents=True, exist_ok=True)
    pretiled = build_pretiled_2x2_input(src, work / f"{prefix}_input_2x2.png", quadrant_size=1024)
    sheet_path = work / f"{prefix}_nb3_2x2.png"
    prompt = _bot.build_leaf_pbr_prompt(sp) if surface == "leaf" else _bot.build_bark_pbr_prompt(sp, surface=surface)

    req = NanoBananaRequest(
        prompt=prompt,
        input_paths=(pretiled,),
        model=model,
        aspect_ratio="1:1",
        image_size="2K",
        thinking_level="high",
    )
    res = run_nano_banana(req, sheet_path, backend=backend, dry_run=dry_run)
    if dry_run:
        return {"species": sp, "surface": surface, "status": "dry_run", "cacheKey": res["cacheKey"]}

    # Capture old normal before overwriting (for Before vs. After visual review)
    old_nrm_path = FM_TEX_DIR / sp / f"{prefix}_normal.png"
    if old_nrm_path.is_file() and not (work / f"{prefix}_old_normal.png").is_file():
        Image.open(old_nrm_path).convert("RGB").save(work / f"{prefix}_old_normal.png", format="PNG")

    # Decode crisp 512px target channels (and keep 1024px raw 2x2 sheet in work)
    maps = _bot.decode_botanical_sheet(
        Image.open(sheet_path),
        surface=surface,
        size=size,
        alpha_ref=job.get("alpha_ref"),
        invert_normal_r=True,
        normal_xy_scale=0.65 if surface == "leaf" else 0.72,
        normal_z_floor=0.70 if surface == "leaf" else 0.55,
        frame_leaf_cutout=(surface == "leaf"),
    )
    for ch, arr in maps.items():
        mode = "RGBA" if (arr.ndim == 3 and arr.shape[2] == 4) else ("RGB" if arr.ndim == 3 else "L")
        Image.fromarray(arr, mode=mode).save(work / f"{prefix}_{ch}.png", format="PNG")
        if install:
            dst_dir = FM_TEX_DIR / sp
            dst_dir.mkdir(parents=True, exist_ok=True)
            Image.fromarray(arr, mode=mode).save(dst_dir / f"{prefix}_{ch}.png", format="PNG")

    # Registration check against source (applying the same petiole crop box for framed leaves)
    src_im = Image.open(src).convert("RGB")
    if surface == "leaf":
        src_rgb = np.asarray(src_im, dtype=np.uint8)
        _, (cx0, cy0, cx1, cy1) = _bot._segment_black_bg_leaf(src_rgb)
        sh_h, sh_w = src_rgb.shape[:2]
        box_norm = (cx0 / sh_w, cy0 / sh_h, cx1 / sh_w, cy1 / sh_h)
        ref_im = _bot._crop_and_resize(src_im, box_norm, size, (0, 0, 0))
    else:
        ref_im = src_im.resize((size, size), Image.Resampling.LANCZOS)
    ref_g = np.asarray(ref_im.convert("L"), dtype=np.float32)
    alb_im = maps["albedo"][..., :3] if maps["albedo"].ndim == 3 else maps["albedo"]
    alb_g = np.asarray(Image.fromarray(alb_im).convert("L"), dtype=np.float32)
    if surface == "leaf" and maps["albedo"].shape[-1] == 4:
        # Compare inside foreground blade + black bg so RGB edge-bleed outside alpha==0 doesn't skew correlation
        fg_mask = (maps["albedo"][..., 3] >= 128).astype(np.float32)
        corr = float(np.corrcoef((ref_g * fg_mask).ravel(), (alb_g * fg_mask).ravel())[0, 1])
    else:
        corr = float(np.corrcoef(ref_g.ravel(), alb_g.ravel())[0, 1])

    elapsed = round(time.monotonic() - t0, 1)
    print(f"[{sp:11s} {surface:5s}] {elapsed:5.1f}s | {res['status']:10s} | corr={corr:.3f} | installed={install}", flush=True)
    return {
        "species": sp,
        "surface": surface,
        "prefix": prefix,
        "elapsedS": elapsed,
        "status": res["status"],
        "corr": round(corr, 4),
        "installed": install,
        "workDir": str(work),
        "cacheKey": res["cacheKey"],
    }


def render_botanical_review_plate(out_png: Path) -> None:
    """Render 16-row visual plate: [Bark Albedo | Old Bark Normal | New Bark Normal | Leaf Albedo | Old Leaf Normal | New Leaf Normal | Leaf Thickness]."""
    tile = 160
    cols = 7
    plate = Image.new("RGB", (tile * cols, tile * len(SPECIES_ORDER)), (18, 20, 24))
    for r, sp in enumerate(SPECIES_ORDER):
        bdir = MASTERS_DIR / sp / "bark"
        ldir = MASTERS_DIR / sp / "foliage"
        paths = [
            bdir / "bark_albedo.png",
            bdir / "bark_old_normal.png",
            bdir / "bark_normal.png",
            ldir / "foliage_albedo.png",
            ldir / "foliage_old_normal.png",
            ldir / "foliage_normal.png",
            ldir / "foliage_thickness.png",
        ]
        for c, p in enumerate(paths):
            if not p.is_file():
                continue
            im = Image.open(p)
            if im.mode == "RGBA":
                bg = Image.new("RGB", im.size, (18, 22, 26))
                bg.paste(im, mask=im.split()[3])
                im = bg
            else:
                im = im.convert("RGB")
            plate.paste(im.resize((tile, tile), Image.Resampling.LANCZOS), (c * tile, r * tile))
    out_png.parent.mkdir(parents=True, exist_ok=True)
    plate.save(out_png, format="PNG")


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--species", default="", help="Optional comma-separated species filter")
    ap.add_argument("--size", type=int, default=512)
    ap.add_argument("--workers", type=int, default=4)
    ap.add_argument("--model", default=DEFAULT_MODEL)
    ap.add_argument("--backend", default="rest", choices=("auto", "sdk", "rest", "cli"))
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--install", action="store_true", help="Write 6-channel + thickness PNGs into forestmodeler/assets/materials/textures/")
    ap.add_argument("--contact-out", type=Path, default=None)
    args = ap.parse_args(argv)

    only = {x.strip() for x in args.species.split(",") if x.strip()} or None
    jobs = discover_jobs(only)
    print(f"Discovered {len(jobs)} botanical surfaces across {len({j['species'] for j in jobs})} species", flush=True)

    results: list[dict] = []
    with ThreadPoolExecutor(max_workers=max(1, args.workers)) as pool:
        futs = [
            pool.submit(
                process_one_job,
                job,
                size=args.size,
                model=args.model,
                backend=args.backend,
                dry_run=args.dry_run,
                install=args.install,
            )
            for job in jobs
        ]
        for fut in as_completed(futs):
            results.append(fut.result())

    results.sort(key=lambda r: (r["species"], r["surface"]))
    if not args.dry_run and args.contact_out is not None:
        render_botanical_review_plate(args.contact_out)
        print(f"Wrote 16-species review plate -> {args.contact_out}", flush=True)

    MASTERS_DIR.mkdir(parents=True, exist_ok=True)
    summary_path = MASTERS_DIR / "botanical_batch_summary.json"
    summary_path.write_text(json.dumps(results, indent=2) + "\n", encoding="utf-8")
    print(f"Wrote summary ({len(results)} surfaces) -> {summary_path}", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
