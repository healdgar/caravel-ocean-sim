#!/usr/bin/env python3
# Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
"""Populate a seamless 2K/1K Gemini Nano Banana 3 PBR library for all 12 NEURAL_PBR_MAT materials.

Builds `<library-dir>/<slug>/<slug>_{albedo,normal,roughness,ao}.png` at 1024x1024 lossless PNG
for every canonical material in `js/wgsl/neural-pbr.js` (`NEURAL_PBR_MAT`), ready for direct
ingestion by `scripts/train-neural-pbr-bank.py --library-dir <library-dir>`:

  - Reuses verified Batch 1 2K Nano Banana 3 masters in `<cache-dir>/land-masters/` at zero API
    cost for: `pedra_lioz` (kind11), `lime_stucco` (kind12), `terracotta_tile` (kind13),
    `cast_iron` (kind18), and `cobble_soil` (kind16, unless `--fresh-cobble` is passed).
  - Reuses `assets/caravel-oak-albedo.png` rotated 90 deg CCW (so wood grain runs strictly
    horizontally along `u`, matching `js/wgsl/neural-pbr.js`) into Stage B pre-tiled 2x2 PBR
    extraction for `oak_timber`.
  - Runs the 2-stage cached `gemini-nano-banana-3` pipeline (Stage A 2K photoreal reference +
    Stage B pre-tiled 2x2 in-place PBR via `build_pretiled_2x2_input` + `make_seamless_tile`)
    for the remaining materials: `pine_spar`, `weathered_deck`, `linen_canvas`, `braided_hemp`,
    `patinated_copper`, and `volcanic_basalt` (plus `cobble_soil` if `--fresh-cobble`).

Usage:
  python3 scripts/nano-banana-neural-pbr.py --dry-run
  python3 scripts/nano-banana-neural-pbr.py --workers 3
  python3 scripts/nano-banana-neural-pbr.py --materials oak_timber,pine_spar
"""
from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
import importlib.util
import json
import os
from pathlib import Path
import shutil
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

# Load shared Stage B pre-tiled 2x2 PBR prompt builder from nano-banana-land-pbr.py.
_land_spec = importlib.util.spec_from_file_location("nb3_land_pbr", SCRIPTS_DIR / "nano-banana-land-pbr.py")
_land_mod = importlib.util.module_from_spec(_land_spec)
sys.modules["nb3_land_pbr"] = _land_mod
_land_spec.loader.exec_module(_land_mod)

SHARED_WATERWORLD_ROOT = Path("/Users/alexwall/dev/waterworld")
SHARED_CACHE_DIR = SHARED_WATERWORLD_ROOT / ".cache" / "nano-banana-3"
DEFAULT_SHARED_CACHE = SHARED_CACHE_DIR if SHARED_CACHE_DIR.is_dir() else DEFAULT_CACHE_DIR
CARAVEL_OAK_ALBEDO = WATERWORLD_ROOT / "assets" / "caravel-oak-albedo.png"

# Ordered 12 canonical materials matching NEURAL_PBR_MAT in js/wgsl/neural-pbr.js (ids 0..11).
MATERIAL_ORDER: tuple[str, ...] = (
    "oak_timber",
    "pine_spar",
    "weathered_deck",
    "pedra_lioz",
    "lime_stucco",
    "terracotta_tile",
    "linen_canvas",
    "braided_hemp",
    "cast_iron",
    "patinated_copper",
    "volcanic_basalt",
    "cobble_soil",
)

MATERIAL_SPECS: dict[str, dict] = {
    "oak_timber": {
        "id": 0,
        "label": "Quarter-sawn Iberian white oak planking & framing",
        "desc": (
            "16th-century weathered quarter-sawn Iberian white oak ship hull timber with long horizontal "
            "fibrous wood grain running strictly left-to-right, dark open earlywood pores and checks, "
            "dense smoother latewood bands, subtle knots, and medullary ray flecks"
        ),
        "reuse_albedo_path": CARAVEL_OAK_ALBEDO,
        "rotate_ccw_90": True,  # assets/caravel-oak-albedo.png grain is vertical; NEURAL_PBR expects horizontal along u!
        "normal_xy_scale": 0.88,
        "ao_floor": 0.44,
        "height_in_ao": 0.28,
        "border_blend": 0.08,
        "delight_strength": 0.25,
    },
    "pine_spar": {
        "id": 1,
        "label": "Oiled Baltic pine & spruce turned masts and spars",
        "desc": (
            "oiled 16th-century Baltic pine and spruce turned ship mast and spar wood with straight horizontal "
            "resinous golden-amber latewood grain bands (smooth satin linseed-oil sheen) alternating with paler "
            "matte earlywood bands, fine tracheid fibers, occasional tight pin knots, and tiny horizontal seasoning checks"
        ),
        "stage_a_prompt": (
            "Flat-lit, shadowless, overcast straight-down orthographic seamless tileable photorealistic PBR albedo texture "
            "filling the entire square frame (zero perspective, zero vignette, zero border, NO plank seams). "
            "Continuous close-up surface of oiled 16th-century Baltic pine and spruce ship mast timber with tight straight "
            "wood grain running strictly HORIZONTALLY left-to-right across the square: alternating warm honey-amber "
            "resinous latewood streaks and pale creamy-ochre earlywood bands, fine parallel fibrous tracheid grain, "
            "two or three tiny tight dark pin knots, and delicate horizontal micro-seasoning checks. "
            "Strictly tileable seamlessly across all four edges."
        ),
        "normal_xy_scale": 1.05,
        "ao_floor": 0.50,
        "height_in_ao": 0.22,
        "border_blend": 0.08,
        "delight_strength": 0.25,
    },
    "weathered_deck": {
        "id": 2,
        "label": "Holystoned scrubbed ship deck planking",
        "desc": (
            "holystoned sand-scrubbed 16th-century ship deck wood grain running strictly left-to-right with "
            "raised smooth silver-bleached hard latewood ridges, eroded rougher soft earlywood valleys, fine "
            "salt-weathered fibrous splinters, and subtle sun-bleached driftwood tone variation"
        ),
        "stage_a_prompt": (
            "Flat-lit, shadowless, overcast straight-down orthographic seamless tileable photorealistic PBR albedo texture "
            "filling the entire square frame (zero perspective, zero vignette, zero border, NO black caulk lines or plank seams). "
            "Continuous close-up surface of holystoned, sand-scrubbed, sun-and-salt-bleached 16th-century sailing ship deck "
            "teak and oak timber with wood grain running strictly HORIZONTALLY left-to-right: pale weathered silver-tan and "
            "warm driftwood-grey raised hard latewood ridges, slightly darker eroded soft earlywood grooves, fine parallel "
            "sand-scrubbed fibrous texture, and shallow weathered wood pores. Strictly tileable seamlessly across all four edges."
        ),
        "normal_xy_scale": 0.90,
        "ao_floor": 0.45,
        "height_in_ao": 0.28,
        "border_blend": 0.08,
        "delight_strength": 0.25,
    },
    "pedra_lioz": {
        "id": 3,
        "label": "Coursed Pedra Lioz & fossiliferous limestone ashlar",
        "reuse_land_master": "kind11_pedra_lioz_ashlar",
    },
    "lime_stucco": {
        "id": 4,
        "label": "Troweled colonial limewash plaster & masonry",
        "reuse_land_master": "kind12_limewash_stucco",
    },
    "terracotta_tile": {
        "id": 5,
        "label": "Kiln-fired Iberian terracotta barrel roof tiles",
        "reuse_land_master": "kind13_terracotta_telha",
    },
    "linen_canvas": {
        "id": 6,
        "label": "Unbleached plain-weave flax sailcloth",
        "desc": (
            "macro close-up of heavy unbleached 16th-century hand-loomed plain-weave flax linen sailcloth with "
            "crisp orthogonal horizontal weft and vertical warp spun yarns, raised over-under thread crowns, "
            "natural flax slubs and bast fibers, and deep dark square inter-yarn shadow pores"
        ),
        "stage_a_prompt": (
            "Flat-lit, shadowless, overcast straight-down orthographic seamless tileable photorealistic PBR albedo texture "
            "filling the entire square frame (zero perspective, zero cloth folds, zero drape shadows, zero seams, zero border). "
            "Macro close-up of heavy unbleached 16th-century maritime plain-weave flax linen sailcloth stretched completely flat: "
            "strictly horizontal weft yarns and strictly vertical warp yarns (~24 to 28 thick hand-spun threads across the tile "
            "width and height) woven in crisp alternating over-under basket crossings, natural warm oatmeal-ecru and raw flax "
            "thread tone variation, subtle irregular spun linen slubs, fuzzy micro-fibrils, and tiny dark recessed square "
            "interstices between yarns. Strictly tileable seamlessly across all four edges."
        ),
        "normal_xy_scale": 0.72,
        "ao_floor": 0.34,
        "height_in_ao": 0.42,
        "border_blend": 0.06,
        "delight_strength": 0.20,
        "snap_even_weave": True,
    },
    "braided_hemp": {
        "id": 7,
        "label": "Hackled spun hemp & Stockholm-tarred cordage",
        "desc": (
            "macro continuous surface of 16th-century 3-strand Z-laid hackled hemp and Stockholm pine-tarred maritime "
            "rope cordage with parallel horizontal rope lays and crisp diagonal twisted strand ridges, waxy dark-amber "
            "pine-tarred crowns (lower roughness), fuzzy twisted bast fibers, and deep recessed spiral valleys"
        ),
        "stage_a_prompt": (
            "Flat-lit, shadowless, overcast straight-down orthographic seamless tileable photorealistic PBR albedo texture "
            "filling the entire square frame (zero perspective, zero background gaps, zero vignette, zero border). "
            "Continuous edge-to-edge macro texture of tightly packed parallel horizontal rows of 16th-century 3-strand Z-laid "
            "twisted hemp ship rigging rope and Stockholm pine-tarred maritime hawser cordage (6 horizontal rope ribs stacked "
            "edge-to-edge filling the entire square, each made of steeply diagonal twisted golden-umber and dark tarred-chestnut "
            "hemp strands with individual coarse spun bast fibers, subtle waxy amber pine-tar sheen on raised strand crowns, "
            "and deep dark recessed spiral crevices between strands). Strictly tileable seamlessly across all four edges."
        ),
        "normal_xy_scale": 0.56,
        "ao_floor": 0.30,
        "height_in_ao": 0.45,
        "border_blend": 0.06,
        "delight_strength": 0.20,
    },
    "cast_iron": {
        "id": 8,
        "label": "Sand-cast ordnance iron & forged hardware",
        "reuse_land_master": "kind18_ordnance_iron",
    },
    "patinated_copper": {
        "id": 9,
        "label": "Cold-rolled hull copper sheathing & gilded bronze",
        "desc": (
            "cold-rolled and hand-planished 16th-century maritime hull copper sheathing and weathered bronze sheet "
            "with fine horizontal mill-roll brush striations running left-to-right, shallow hammered dimples, "
            "smooth glossy burnished reddish-bronze copper flats (very low dark roughness) contrasted against "
            "rough chalky sea-salt turquoise-sage crystalline verdigris and dark brown cuprite oxide crusts (high bright roughness)"
        ),
        "stage_a_prompt": (
            "Flat-lit, shadowless, overcast straight-down orthographic seamless tileable photorealistic PBR albedo texture "
            "filling the entire square frame (zero perspective, zero vignette, zero border, NO rivets or rectangular sheet grid). "
            "Continuous close-up surface of cold-rolled and lightly hand-hammered 16th-century naval hull copper sheathing and "
            "weathered marine bronze: rich burnished warm reddish-copper and antique bronze metallic surface with fine subtle "
            "horizontal rolling striations running left-to-right, gentle shallow planishing hammer marks, darkened bronze-umber "
            "tarnish mottling, and realistic organic patches of pale sea-salt turquoise-sage crystalline verdigris corrosion "
            "clinging in shallow recesses (~25% verdigris patina, ~75% burnished/tarnished copper metal). "
            "Strictly tileable seamlessly across all four edges."
        ),
        "normal_xy_scale": 1.05,
        "ao_floor": 0.52,
        "height_in_ao": 0.25,
        "border_blend": 0.08,
        "delight_strength": 0.20,
    },
    "volcanic_basalt": {
        "id": 10,
        "label": "Fractured coastal basalt cliffs & plagioclase rock",
        "desc": (
            "fractured dark coastal volcanic basalt cliff and boulder rock face with sharp angular conchoidal cleavage "
            "facets, jagged hairline cooling fissures, scattered tiny volcanic gas vesicles and pits, pale grey "
            "plagioclase and quartz mineral crystal flecks (slightly smoother crystalline specular spots), and matte "
            "rough fractured basalt matrix"
        ),
        "stage_a_prompt": (
            "Flat-lit, shadowless, overcast straight-down orthographic seamless tileable photorealistic PBR albedo texture "
            "filling the entire square frame (zero perspective, zero vignette, zero border, NO moss, NO grass, NO soil). "
            "Continuous close-up of fractured dark coastal volcanic basalt cliff rock: sharp angular conchoidal rock fracture "
            "facets and stepped cleavage planes in natural dark charcoal-slate, cool basalt grey, and muted weathered iron-grey "
            "mineral tones, crisp jagged hairline cooling cracks, scattered small porous volcanic gas vesicles, and fine tiny "
            "pale grey plagioclase crystal mineral flecks. Strictly tileable seamlessly across all four edges."
        ),
        "normal_xy_scale": 0.85,
        "ao_floor": 0.34,
        "height_in_ao": 0.38,
        "border_blend": 0.08,
        "delight_strength": 0.25,
    },
    "cobble_soil": {
        "id": 11,
        "label": "Foot-polished granite setts & packed harbour grit",
        "reuse_land_master": "kind16_calcada_cobble",
        "desc": (
            "16th-century foot-polished granite and limestone harbour cobblestones tightly set in packed sandy-brown "
            "harbour grit and crushed shell soil with smooth worn mineral stone crowns and rough gritty recessed joints"
        ),
        "stage_a_prompt": (
            "Flat-lit, shadowless, overcast straight-down orthographic seamless tileable photorealistic PBR albedo texture "
            "filling the entire square frame (zero perspective, zero vignette, zero border). "
            "Tightly fitted 16th-century weathered granite and pale limestone harbour cobblestones (roughly 7 to 8 irregular "
            "hand-cut setts across the tile width) with foot-polished mineral-flecked stone crowns embedded in packed "
            "sandy-ochre harbour grit and fine gravel joints. Strictly tileable seamlessly across all four edges."
        ),
        "normal_xy_scale": 1.05,
        "ao_floor": 0.34,
        "height_in_ao": 0.45,
        "border_blend": 0.08,
        "delight_strength": 0.25,
    },
}


def load_api_key_into_env(env_file: Path | None = None) -> bool:
    """Load GEMINI_API_KEY / GOOGLE_API_KEY from env or `.env.local` without ever logging it."""
    for var in ("GEMINI_API_KEY", "GOOGLE_API_KEY"):
        val = os.environ.get(var)
        if val and val.strip():
            return True
    candidates: list[Path] = []
    if env_file is not None:
        candidates.append(env_file)
    candidates.extend([
        WATERWORLD_ROOT / ".env.local",
        WATERWORLD_ROOT / ".env",
        SHARED_WATERWORLD_ROOT / ".env.local",
        SHARED_WATERWORLD_ROOT / ".env",
        Path.home() / ".env",
    ])
    for path in candidates:
        if not path.is_file():
            continue
        try:
            for raw_line in path.read_text(encoding="utf-8", errors="ignore").splitlines():
                line = raw_line.strip()
                if not line or line.startswith("#"):
                    continue
                if line.startswith("export "):
                    line = line[7:].strip()
                if "=" not in line:
                    continue
                k, v = line.split("=", 1)
                k = k.strip()
                if k in ("GEMINI_API_KEY", "GOOGLE_API_KEY"):
                    v = v.strip().strip('"').strip("'")
                    if v:
                        os.environ[k] = v
                        return True
        except OSError:
            continue
    return False


def measure_pbr_quality(maps: dict[str, np.ndarray]) -> dict[str, float]:
    """Compute seam continuity, normal amplitude, roughness span, and AO depth diagnostics."""
    alb = maps["albedo"].astype(np.float32) / 255.0
    nrm = maps["normal"].astype(np.float32) / 255.0
    rgh = maps["roughness"].astype(np.float32) / 255.0
    ao = maps["ao"].astype(np.float32) / 255.0

    nx = nrm[..., 0] * 2.0 - 1.0
    ny = nrm[..., 1] * 2.0 - 1.0
    nz = nrm[..., 2] * 2.0 - 1.0
    n_energy = float(np.mean(np.hypot(nx - nx.mean(), ny - ny.mean())))
    seam_lr = float(np.mean(np.abs(alb[:, 0] - alb[:, -1])))
    seam_tb = float(np.mean(np.abs(alb[0, :] - alb[-1, :])))
    n_seam_lr = float(np.mean(np.abs(nrm[:, 0] - nrm[:, -1])))
    n_seam_tb = float(np.mean(np.abs(nrm[0, :] - nrm[-1, :])))
    return {
        "albStd": round(float(np.std(alb)), 4),
        "normalEnergy": round(n_energy, 4),
        "normalMeanZ": round(float(nz.mean()), 4),
        "roughMean": round(float(rgh.mean()), 4),
        "roughStd": round(float(rgh.std()), 4),
        "roughP98P2": round(float(np.percentile(rgh, 98) - np.percentile(rgh, 2)), 4),
        "aoMean": round(float(ao.mean()), 4),
        "aoStd": round(float(ao.std()), 4),
        "seamAlbLR": round(seam_lr, 4),
        "seamAlbTB": round(seam_tb, 4),
        "seamNrmLR": round(n_seam_lr, 4),
        "seamNrmTB": round(n_seam_tb, 4),
    }


def process_one_material(
    slug: str,
    *,
    cache_dir: Path,
    library_dir: Path,
    masters_dir: Path,
    land_masters_dir: Path,
    model: str = DEFAULT_MODEL,
    backend: str = "rest",
    master_size: int = 1024,
    dry_run: bool = False,
    fresh_cobble: bool = False,
) -> dict:
    spec = MATERIAL_SPECS[slug]
    t0 = time.monotonic()
    lib_mat_dir = library_dir / slug
    work_dir = masters_dir / slug

    # Path 1: Reuse verified Batch 1 2K Nano Banana 3 master at zero API cost.
    land_name = spec.get("reuse_land_master")
    if land_name and not (slug == "cobble_soil" and fresh_cobble):
        src_dir = land_masters_dir / land_name
        required = {ch: src_dir / f"{land_name}_{ch}.png" for ch in ("albedo", "normal", "roughness", "ao")}
        missing = [str(p) for p in required.values() if not p.is_file()]
        if missing:
            raise FileNotFoundError(f"Missing Batch 1 master maps for {slug} ({land_name}): {missing}")
        if dry_run:
            return {
                "id": spec["id"],
                "slug": slug,
                "mode": "reuse_land_master",
                "sourceDir": str(src_dir),
                "libraryDir": str(lib_mat_dir),
            }
        lib_mat_dir.mkdir(parents=True, exist_ok=True)
        maps: dict[str, np.ndarray] = {}
        for ch, src_p in required.items():
            dst_p = lib_mat_dir / f"{slug}_{ch}.png"
            im = Image.open(src_p)
            mode = "RGB" if ch in ("albedo", "normal") else "L"
            im = im.convert(mode)
            if im.size != (master_size, master_size):
                im = im.resize((master_size, master_size), Image.Resampling.LANCZOS)
            arr = np.asarray(im, dtype=np.uint8)
            if ch == "normal":
                arr = convert_camera_normal_to_opengl(arr, invert_r=False, invert_g=False, xy_scale=1.0, z_floor=0.25)
                Image.fromarray(arr, mode="RGB").save(dst_p, format="PNG")
            else:
                shutil.copyfile(src_p, dst_p) if im.size == Image.open(src_p).size else im.save(dst_p, format="PNG")
            maps[ch] = arr
        stats = measure_pbr_quality(maps)
        elapsed = round(time.monotonic() - t0, 2)
        print(
            f"[{spec['id']:2d} {slug:<16}] reused {land_name} in {elapsed}s "
            f"| nE={stats['normalEnergy']:.3f} rStd={stats['roughStd']:.3f} seam={stats['seamAlbLR']:.3f}/{stats['seamAlbTB']:.3f}",
            flush=True,
        )
        return {
            "id": spec["id"],
            "slug": slug,
            "mode": "reuse_land_master",
            "sourceMaster": land_name,
            "elapsedS": elapsed,
            "stats": stats,
        }

    # Path 2: Stage A (reused albedo OR fresh 2K NB3 reference) -> Stage B pre-tiled 2x2 NB3 PBR.
    work_dir.mkdir(parents=True, exist_ok=True)
    reuse_albedo = spec.get("reuse_albedo_path")
    if reuse_albedo is not None:
        src_p = Path(reuse_albedo)
        if not src_p.is_file():
            raise FileNotFoundError(f"Expected source albedo not found for {slug}: {src_p}")
        if spec.get("rotate_ccw_90"):
            ref_path = work_dir / f"{slug}_stageA_rotated90.png"
            if not dry_run:
                im = Image.open(src_p).convert("RGB").transpose(Image.Transpose.ROTATE_90)
                im.save(ref_path, format="PNG")
            stage_a_res = {"status": "reused_source_rotated90", "source": str(src_p), "outPath": str(ref_path)}
        else:
            ref_path = src_p
            stage_a_res = {"status": "reused_source", "outPath": str(ref_path)}
    else:
        ref_path = work_dir / f"{slug}_stageA_ref.png"
        req_a = NanoBananaRequest(
            prompt=spec["stage_a_prompt"],
            input_paths=(),
            model=model,
            aspect_ratio="1:1",
            image_size="2K",
            thinking_level="high",
        )
        stage_a_res = run_nano_banana(req_a, ref_path, cache_dir=cache_dir, backend=backend, dry_run=dry_run)

    if dry_run:
        return {
            "id": spec["id"],
            "slug": slug,
            "mode": "nb3_stageB_only" if reuse_albedo is not None else "nb3_2stage",
            "stageA": stage_a_res,
            "libraryDir": str(lib_mat_dir),
        }

    pretiled_path = build_pretiled_2x2_input(ref_path, work_dir / f"{slug}_input_2x2.png", quadrant_size=master_size)
    sheet_path = work_dir / f"{slug}_nb3_2x2.png"
    req_b = NanoBananaRequest(
        prompt=_land_mod.build_land_pbr_prompt(spec["desc"], seamless_hint=True),
        input_paths=(pretiled_path,),
        model=model,
        aspect_ratio="1:1",
        image_size="2K",
        thinking_level="high",
    )
    stage_b_res = run_nano_banana(req_b, sheet_path, cache_dir=cache_dir, backend=backend, dry_run=False)

    sh = Image.open(sheet_path).convert("RGB")
    q_alb, q_nrm, q_hgt, q_rgh = split_grid_sheet(sh, 2, 2)
    alb = np.asarray(q_alb.resize((master_size, master_size), Image.Resampling.LANCZOS), dtype=np.uint8)
    nrm = convert_camera_normal_to_opengl(
        np.asarray(q_nrm.resize((master_size, master_size), Image.Resampling.LANCZOS), dtype=np.uint8),
        invert_r=True,
        invert_g=False,
        xy_scale=float(spec["normal_xy_scale"]),
        z_floor=0.28,
    )
    hgt = clean_depth_map(
        np.asarray(q_hgt.convert("L").resize((master_size, master_size), Image.Resampling.LANCZOS), dtype=np.uint8)
    )
    rgh = np.asarray(q_rgh.convert("L").resize((master_size, master_size), Image.Resampling.LANCZOS), dtype=np.uint8)

    if spec.get("snap_even_weave"):
        # Snap periodic woven cloth to an exact even number of threads along both U and V so
        # half-period seamless wrapping lands strictly in-phase across both warp and weft.
        gray = alb.mean(axis=-1).astype(np.float32) / 255.0
        gray -= gray.mean()
        sx = np.abs(np.fft.rfft(gray, axis=1)).mean(axis=0)
        sy = np.abs(np.fft.rfft(gray, axis=0)).mean(axis=1)
        kx = 16 + int(np.argmax(sx[16:80]))
        ky = 16 + int(np.argmax(sy[16:80]))
        tx = kx - (kx % 2)
        ty = ky - (ky % 2)
        cw = max(master_size // 2, int(round(master_size * (tx / float(kx)))))
        ch = max(master_size // 2, int(round(master_size * (ty / float(ky)))))
        x0 = (master_size - cw) // 2
        y0 = (master_size - ch) // 2
        if cw < master_size or ch < master_size:
            def _crop_resize(arr: np.ndarray, is_rgb: bool) -> np.ndarray:
                cropped = arr[y0 : y0 + ch, x0 : x0 + cw]
                return np.asarray(
                    Image.fromarray(cropped, mode="RGB" if is_rgb else "L").resize(
                        (master_size, master_size), Image.Resampling.LANCZOS
                    ),
                    dtype=np.uint8,
                )
            alb = _crop_resize(alb, True)
            nrm = convert_camera_normal_to_opengl(_crop_resize(nrm, True), invert_r=False, z_floor=0.28)
            hgt = _crop_resize(hgt, False)
            rgh = _crop_resize(rgh, False)

    border = float(spec.get("border_blend", 0.08))
    delight = float(spec.get("delight_strength", 0.25))
    alb = make_seamless_tile(alb, size=master_size, border_blend=border, delight_strength=delight, is_normal=False)
    nrm = make_seamless_tile(nrm, size=master_size, border_blend=border, is_normal=True)
    hgt = make_seamless_tile(hgt, size=master_size, border_blend=border, is_normal=False)
    rgh = make_seamless_tile(rgh, size=master_size, border_blend=border, is_normal=False)

    ao_floor = float(spec["ao_floor"])
    w_h = float(spec["height_in_ao"])
    cav_ao, spec_map = derive_ao_and_specular_from_pbr(hgt, rgh, ao_floor=ao_floor)
    h_shaped = np.clip(ao_floor + (1.0 - ao_floor) * (hgt.astype(np.float32) / 255.0), 0.0, 1.0)
    ao_combined = np.clip(
        np.round(((1.0 - w_h) * (cav_ao.astype(np.float32) / 255.0) + w_h * h_shaped) * 255.0),
        0,
        255,
    ).astype(np.uint8)

    # Save full diagnostic maps in work_dir, and clean 4-map set in library_dir/<slug>/
    full_maps = {
        "albedo": alb,
        "normal": nrm,
        "height": hgt,
        "roughness": rgh,
        "ao": ao_combined,
        "specular": spec_map,
    }
    for ch, arr in full_maps.items():
        Image.fromarray(arr, mode="RGB" if arr.ndim == 3 else "L").save(work_dir / f"{slug}_{ch}.png", format="PNG")

    lib_mat_dir.mkdir(parents=True, exist_ok=True)
    for ch in ("albedo", "normal", "roughness", "ao"):
        arr = full_maps[ch]
        Image.fromarray(arr, mode="RGB" if arr.ndim == 3 else "L").save(lib_mat_dir / f"{slug}_{ch}.png", format="PNG")

    # Cross-quadrant registration correlation against Stage A input
    ref_g = np.asarray(Image.open(ref_path).convert("L").resize((master_size, master_size), Image.Resampling.LANCZOS), dtype=np.float32)
    alb_g = np.asarray(q_alb.convert("L").resize((master_size, master_size), Image.Resampling.LANCZOS), dtype=np.float32)
    corr = float(np.corrcoef(ref_g.ravel(), alb_g.ravel())[0, 1])

    stats = measure_pbr_quality(full_maps)
    elapsed = round(time.monotonic() - t0, 1)
    print(
        f"[{spec['id']:2d} {slug:<16}] done in {elapsed}s "
        f"(stageA={stage_a_res['status']}, stageB={stage_b_res['status']}, corr={corr:.3f}) "
        f"| nE={stats['normalEnergy']:.3f} rStd={stats['roughStd']:.3f} seam={stats['seamAlbLR']:.3f}/{stats['seamAlbTB']:.3f}",
        flush=True,
    )
    return {
        "id": spec["id"],
        "slug": slug,
        "mode": "nb3_stageB_only" if reuse_albedo is not None else "nb3_2stage",
        "elapsedS": elapsed,
        "corr": round(corr, 4),
        "stageA": stage_a_res["status"],
        "stageB": stage_b_res["status"],
        "stats": stats,
    }


def render_contact_sheet(library_dir: Path, out_png: Path, tile_size: int = 256) -> Path:
    """Render a labeled 12-row x 4-column contact sheet (Albedo | Normal | Roughness | AO)."""
    from PIL import ImageDraw, ImageFont

    label_w = 220
    header_h = 36
    cols = ("albedo", "normal", "roughness", "ao")
    col_titles = ("Albedo (De-lit)", "Normal (OpenGL TS)", "Roughness", "Cavity AO")
    sheet_w = label_w + tile_size * 4
    sheet_h = header_h + tile_size * len(MATERIAL_ORDER)
    sheet = Image.new("RGB", (sheet_w, sheet_h), (20, 22, 26))
    draw = ImageDraw.Draw(sheet)

    try:
        font = ImageFont.truetype("/System/Library/Fonts/Helvetica.ttc", 16)
        small = ImageFont.truetype("/System/Library/Fonts/Helvetica.ttc", 13)
    except OSError:
        font = ImageFont.load_default()
        small = font

    draw.text((12, 9), "NEURAL_PBR_MAT (0..11)", fill=(235, 235, 240), font=font)
    for c, title in enumerate(col_titles):
        draw.text((label_w + c * tile_size + 10, 9), title, fill=(235, 235, 240), font=font)

    for r, slug in enumerate(MATERIAL_ORDER):
        y = header_h + r * tile_size
        spec = MATERIAL_SPECS[slug]
        draw.rectangle([0, y, label_w - 1, y + tile_size - 1], fill=(28, 31, 37) if r % 2 == 0 else (22, 25, 30))
        draw.text((12, y + 18), f"{spec['id']:2d}. {slug}", fill=(245, 225, 175), font=font)
        # Wrap label cleanly onto 2-3 lines inside left gutter
        words = spec["label"].split()
        lines: list[str] = []
        cur = ""
        for w in words:
            cand = f"{cur} {w}".strip()
            if len(cand) > 24 and cur:
                lines.append(cur)
                cur = w
            else:
                cur = cand
        if cur:
            lines.append(cur)
        for li, line in enumerate(lines[:4]):
            draw.text((12, y + 48 + li * 18), line, fill=(185, 192, 204), font=small)

        src_tag = "Batch1 NB3" if spec.get("reuse_land_master") else ("Oak + NB3 2x2" if spec.get("reuse_albedo_path") else "Fresh 2K NB3")
        draw.text((12, y + tile_size - 28), src_tag, fill=(125, 195, 155), font=small)

        mat_dir = library_dir / slug
        for c, ch in enumerate(cols):
            p = mat_dir / f"{slug}_{ch}.png"
            if p.is_file():
                im = Image.open(p).convert("RGB").resize((tile_size, tile_size), Image.Resampling.LANCZOS)
                sheet.paste(im, (label_w + c * tile_size, y))

    out_png.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(out_png, format="PNG")
    return out_png


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument(
        "--materials",
        default=",".join(MATERIAL_ORDER),
        help="Comma-separated material slugs to process (default: all 12)",
    )
    ap.add_argument("--cache-dir", type=Path, default=DEFAULT_SHARED_CACHE)
    ap.add_argument("--library-dir", type=Path, default=None, help="Output library dir (default: <cache-dir>/neural-pbr-library)")
    ap.add_argument("--masters-dir", type=Path, default=None, help="Scratch Stage A/B dir (default: <cache-dir>/neural-pbr-masters)")
    ap.add_argument("--land-masters-dir", type=Path, default=None, help="Batch 1 land-masters dir (default: <cache-dir>/land-masters)")
    ap.add_argument("--env-file", type=Path, default=None, help="Optional .env.local path for GEMINI_API_KEY")
    ap.add_argument("--workers", type=int, default=3, help="Parallel API workers (default: 3)")
    ap.add_argument("--size", type=int, default=1024, help="Master PBR output resolution (default: 1024)")
    ap.add_argument("--model", default=DEFAULT_MODEL)
    ap.add_argument("--backend", default="rest", choices=("auto", "sdk", "rest", "cli"))
    ap.add_argument("--fresh-cobble", action="store_true", help="Generate fresh cobble_soil via NB3 instead of reusing kind16")
    ap.add_argument("--contact-out", type=Path, default=None, help="Optional 12-material contact sheet PNG output path")
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args(argv)

    cache_dir = args.cache_dir.resolve()
    library_dir = (args.library_dir or (cache_dir / "neural-pbr-library")).resolve()
    masters_dir = (args.masters_dir or (cache_dir / "neural-pbr-masters")).resolve()
    land_masters_dir = (args.land_masters_dir or (cache_dir / "land-masters")).resolve()

    slugs = [s.strip() for s in args.materials.split(",") if s.strip()]
    unknown = [s for s in slugs if s not in MATERIAL_SPECS]
    if unknown:
        ap.error(f"Unknown material slug(s): {unknown}. Valid: {list(MATERIAL_ORDER)}")

    if not args.dry_run:
        has_key = load_api_key_into_env(args.env_file)
        needs_api = any(
            not (MATERIAL_SPECS[s].get("reuse_land_master") and not (s == "cobble_soil" and args.fresh_cobble))
            for s in slugs
        )
        if needs_api and not has_key and args.backend in ("rest", "sdk"):
            raise SystemExit("GEMINI_API_KEY not found in environment or .env.local")

    results: dict[str, dict] = {}
    with ThreadPoolExecutor(max_workers=max(1, args.workers)) as pool:
        futs = {
            pool.submit(
                process_one_material,
                s,
                cache_dir=cache_dir,
                library_dir=library_dir,
                masters_dir=masters_dir,
                land_masters_dir=land_masters_dir,
                model=args.model,
                backend=args.backend,
                master_size=args.size,
                dry_run=args.dry_run,
                fresh_cobble=args.fresh_cobble,
            ): s
            for s in slugs
        }
        for fut in as_completed(futs):
            s = futs[fut]
            results[s] = fut.result()

    ordered = {s: results[s] for s in MATERIAL_ORDER if s in results}
    if args.dry_run:
        print(json.dumps(ordered, indent=2))
        return 0

    masters_dir.mkdir(parents=True, exist_ok=True)
    (masters_dir / "neural_pbr_summary.json").write_text(json.dumps(ordered, indent=2) + "\n", encoding="utf-8")

    if args.contact_out is not None:
        render_contact_sheet(library_dir, args.contact_out)
        print(f"Wrote 12-material contact sheet -> {args.contact_out}", flush=True)

    print(json.dumps(ordered, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
