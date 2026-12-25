#!/usr/bin/env python3
# Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
"""Offline Nano Banana 3 + Tripo 3D H3.1 PBR pipeline for Waterworld wild game & birds.

Covers the 4 physical 3D wildlife species (deer, rabbit, pigeon, gull):
  Stage `refs` : Generate 2K lossless flat-lit studio reference images via `gemini-nano-banana-3`
                 with strict neutral symmetrical poses (quadruped standing for deer/rabbit,
                 level open-wing gliding T-pose for pigeon/gull).
  Stage `tripo`: Generate Tripo 3D H3.1 Ultra (`v3.1-20260211`, geometry_quality=detailed,
                 texture_quality=detailed) GLBs from those studio refs into the shared `.tripo/` cache.
  Stage `pbr`  : Pre-tile each Blender Cycles-baked clean anatomical UV pelt into an exact 2x2
                 grid `[src | src] / [src | src]` and extract pixel-locked 2K->1K de-lit Albedo,
                 OpenGL tangent-space Normal, Relative Relief, and Roughness in ONE NB3 call.
                 Writes runtime assets under `assets/wildlife/game/`:
                   - `wildlife-<species>.jpg`         (1024x1024 sRGB de-lit albedo)
                   - `wildlife-<species>-detail.webp` (1024x1024 RGBA: RGB=OpenGL tangent normal, A=roughness)

Never imported by the runtime game bundle. Never prints or commits API keys.

Usage:
  python3 scripts/nano-banana-wildlife-pbr.py --stage refs [--dry-run]
  python3 scripts/nano-banana-wildlife-pbr.py --stage tripo [--species deer,rabbit]
  python3 scripts/nano-banana-wildlife-pbr.py --stage pbr [--workers 4]
"""
from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import time

import numpy as np
from PIL import Image

SCRIPTS_DIR = Path(__file__).resolve().parent
WORKTREE_ROOT = SCRIPTS_DIR.parent
MAIN_WATERWORLD_ROOT = Path("/Users/alexwall/dev/waterworld")
SHARED_CACHE_DIR = (
    MAIN_WATERWORLD_ROOT / ".cache" / "nano-banana-3"
    if (MAIN_WATERWORLD_ROOT / ".cache" / "nano-banana-3").is_dir()
    else WORKTREE_ROOT / ".cache" / "nano-banana-3"
)
SHARED_TRIPO_DIR = (
    MAIN_WATERWORLD_ROOT / ".tripo" / "wildlife-game"
    if (MAIN_WATERWORLD_ROOT / ".tripo").is_dir()
    else WORKTREE_ROOT / ".tripo" / "wildlife-game"
)
TRIPO_BIN = os.environ.get("TRIPO_BIN") or (
    "/opt/homebrew/bin/tripo" if Path("/opt/homebrew/bin/tripo").exists() else "tripo"
)
OUT_GAME_TEX_DIR = WORKTREE_ROOT / "assets" / "wildlife" / "game"
WILDLIFE_CACHE_DIR = SHARED_CACHE_DIR / "wildlife-game"

sys.path.insert(0, str(SCRIPTS_DIR))
from nano_banana_pbr import (  # noqa: E402
    DEFAULT_MODEL,
    NanoBananaRequest,
    build_pretiled_2x2_input,
    clean_depth_map,
    convert_camera_normal_to_opengl,
    run_nano_banana,
    split_grid_sheet,
)

SPECIES_ORDER = ("deer", "rabbit", "pigeon", "gull", "camel", "parrot", "pelican")

SPECIES_SPECS: dict[str, dict] = {
    "deer": {
        "index": 0,
        "desc": (
            "16th-century European red deer stag (Cervus elaphus) coat pelt UV map: short sleek "
            "chestnut-russet and tawny-brown fur hairs following body flow, pale cream belly and "
            "rump patch, matte ridged bone antlers, dark glossy eyes and wet nose leather, hard dark cloven hooves"
        ),
        "ref_prompt": (
            "Photorealistic 3D asset reference photograph of a single realistic 16th-century European "
            "red deer stag (Cervus elaphus) standing squarely and symmetrically on all four slender legs "
            "facing three-quarter front-right (about 35 degrees), head and neck held straight forward in "
            "line with its spine, majestic symmetrical branching 8-point bone antlers, rich reddish-brown "
            "coat with lighter cream-buff rump patch and short tufted tail, slender lower legs with all "
            "four dark cloven hooves cleanly separated and planted on an invisible flat plane. Full animal "
            "completely inside the square frame with generous white margin around antlers and hooves. "
            "Flat even diffuse shadowless studio lighting, pure solid #FFFFFF white background, NO ground "
            "plane, NO grass, NO floor shadow, NO pedestal, NO rocks."
        ),
        "normal_xy_scale": 0.92,
        "rough_range": (0.45, 0.88),
        "tripo_model": "v3.1-20260211",
    },
    "rabbit": {
        "index": 1,
        "desc": (
            "wild European rabbit (Oryctolagus cuniculus) fur pelt UV map: fine dense grizzled "
            "agouti-brown, grey-buff, and warm sandy-rufous directional rabbit fur, velvety inner ear "
            "skin, soft fluffy white cotton scut tail and pale cream belly fur, glossy dark eye and pink nose"
        ),
        "ref_prompt": (
            "Photorealistic 3D asset reference photograph of a single realistic European wild rabbit "
            "(Oryctolagus cuniculus) in a clean symmetrical alert standing quadruped posture with all four "
            "legs and paws clearly separated and planted on an invisible flat plane (visible daylight gap "
            "under its belly between front paws and crouched hind legs), facing three-quarter front-right "
            "(about 35 degrees), head held straight forward in line with its spine, two tall upright "
            "symmetrical dark-tipped ears, dense grizzled agouti-brown and warm grey-buff fur with pale "
            "cream underside and a plump fluffy white upturned cotton tail (scut), dark glossy eyes. "
            "Full animal completely inside the square frame with generous white margin. Flat even diffuse "
            "shadowless studio lighting, pure solid #FFFFFF white background, NO ground plane, NO grass, "
            "NO floor shadow, NO pedestal."
        ),
        "normal_xy_scale": 0.88,
        "rough_range": (0.55, 0.92),
        "tripo_model": "v3.1-20260211",
    },
    "pigeon": {
        "index": 2,
        "desc": (
            "16th-century rock dove / dovecote pigeon (Columba livia) plumage UV map: layered crisp "
            "slate-blue-grey body feathers, distinct overlapping primary and secondary wing flight feathers "
            "with twin dark charcoal wing bars, glossy iridescent emerald-green and violet neck plumage, "
            "dark terminal tail band, pale cere on matte beak, orange-amber eye"
        ),
        "ref_prompt": (
            "Photorealistic 3D ornithological asset reference photograph of a single realistic rock dove "
            "pigeon (Columba livia) in level horizontal gliding flight with BOTH wings fully outstretched "
            "straight out horizontally left and right in a clean symmetrical T-pose flight posture, viewed "
            "from a three-quarter front-top angle (about 30 degrees off front, 25 degrees elevated) so both "
            "outstretched wings, round head, dark beak with white cere, plump breast, neatly fanned "
            "slate-grey tail with dark terminal bar, and small pink feet tucked cleanly back beneath the "
            "tail are all clearly visible and unobstructed. Crisp slate blue-grey plumage, two distinct "
            "black wing bars across each wing, shimmering iridescent green-and-purple neck sheen, bright "
            "orange-amber eyes. Full bird completely inside the square frame with generous white margin "
            "around both wingtips. Flat even diffuse shadowless studio lighting, pure solid #FFFFFF white "
            "background, NO perch, NO sky, NO motion blur, NO shadows, NO stand."
        ),
        "normal_xy_scale": 1.05,
        "rough_range": (0.38, 0.84),
        "tripo_model": "v3.1-20260211",
    },
    "gull": {
        "index": 3,
        "desc": (
            "coastal harbor seagull (Larus michahellis / herring gull) plumage UV map: crisp clean "
            "snow-white head, breast, belly, and tail feathers, smooth overlapping pale pearl-grey mantle "
            "and wing covert feathers, sharply defined jet-black outer primary flight feathers with small "
            "white mirror spots, smooth waxy yellow hooked beak with red gonys spot, glossy dark eye"
        ),
        "ref_prompt": (
            "Photorealistic 3D ornithological asset reference photograph of a single realistic coastal "
            "European yellow-legged / herring harbor seagull (Larus michahellis) in level horizontal "
            "soaring flight with BOTH long slender pointed wings fully outstretched straight out "
            "horizontally left and right in a clean symmetrical glider T-pose posture, viewed from a "
            "three-quarter front-top angle (about 30 degrees off front, 25 degrees elevated) so both long "
            "outstretched wings, snow-white head and belly, hooked bright yellow beak with red spot on "
            "lower mandible, pale silver-grey mantle and upper wings with crisp jet-black wingtips and "
            "small white primary tips, clean white fanned tail, and yellow webbed feet tucked neatly back "
            "under the tail are all clearly visible and unobstructed. Full bird completely inside the "
            "square frame with generous white margin around both wingtips. Flat even diffuse shadowless "
            "studio lighting, pure solid #FFFFFF white background, NO ocean, NO clouds, NO motion blur, "
            "NO shadows, NO stand."
        ),
        "normal_xy_scale": 1.02,
        "rough_range": (0.35, 0.82),
        "tripo_model": "v3.1-20260211",
    },
    "camel": {
        "index": 4,
        "desc": (
            "16th-century Arabian dromedary camel (Camelus dromedarius) coat pelt UV map: dense warm "
            "sandy-ochre and desert-tan wooly coat hair following neck, single dorsal hump, flanks, "
            "and slender legs, slightly shaggier crown/throat/hump crest wool, leathery dark calloused "
            "knee pads and broad padded two-toed desert feet, dark glossy eyes and split muzzle nostrils"
        ),
        "ref_prompt": "Bareback Arabian dromedary camel studio neutral standing quadruped reference.",
        "normal_xy_scale": 0.94,
        "rough_range": (0.48, 0.90),
        "tripo_model": "v3.1-20260211",
    },
    "parrot": {
        "index": 5,
        "desc": (
            "tropical Scarlet Macaw parrot (Ara macao) plumage UV map: vivid scarlet-crimson head, "
            "breast, back, and upper wing covert feathers, bright canary-yellow median wing band, "
            "cobalt-blue outer primary flight feathers and rump, bare pale-cream facial cheek skin, "
            "smooth ivory-and-black curved hooked beak, long scarlet-and-blue tail feathers, glossy dark eye"
        ),
        "ref_prompt": "Scarlet Macaw parrot spread-wing gliding flight studio reference.",
        "normal_xy_scale": 1.04,
        "rough_range": (0.36, 0.84),
        "tripo_model": "v3.1-20260211",
    },
    "pelican": {
        "index": 6,
        "desc": (
            "coastal Brown Pelican (Pelecanus occidentalis) plumage UV map: crisp silver-grey and "
            "warm smoky-brown layered wing covert and mantle feathers, dark charcoal-brown outer "
            "primary flight feathers, creamy pale-yellow crown and white neck stripe with rich chestnut "
            "hindneck, long matte slate-and-ochre upper bill with leathery dark olive-grey gular throat pouch"
        ),
        "ref_prompt": "Coastal Brown Pelican spread-wing gliding flight studio reference.",
        "normal_xy_scale": 1.02,
        "rough_range": (0.36, 0.85),
        "tripo_model": "v3.1-20260211",
    },
}


def load_env_key_into_process() -> None:
    """Load GEMINI_API_KEY / GOOGLE_API_KEY from shared repo .env.local without ever logging it."""
    if os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_API_KEY"):
        return
    for env_file in (
        WORKTREE_ROOT / ".env.local",
        MAIN_WATERWORLD_ROOT / ".env.local",
        WORKTREE_ROOT / ".env",
        MAIN_WATERWORLD_ROOT / ".env",
    ):
        if not env_file.is_file():
            continue
        try:
            for raw_line in env_file.read_text(encoding="utf-8", errors="ignore").splitlines():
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
                        return
        except OSError:
            continue


def build_uv_pelt_pbr_prompt(desc: str) -> str:
    """In-place 2x2 UV pelt PBR decomposition prompt locking 1:1 pixel UV coordinates."""
    return (
        "This input image is an exact 2x2 grid containing four identical copies of an unwrapped 3D animal "
        f"UV texture pelt ({desc}). Transform EACH of the four quadrants IN PLACE at strict 1:1 pixel-locked "
        "UV coordinates — DO NOT shift, zoom, crop, mirror, rotate, rearrange UV islands, or add borders, "
        "labels, grid lines, or text:\n"
        "• TOP-LEFT quadrant (De-Lit Albedo): Pure lighting-free, shadow-free, highlight-free flat diffuse "
        "basecolor albedo of the exact same UV islands. Remove all directional studio shadows, ambient "
        "darkening, and specular glare while sharpening crisp biological fur/feather/antler/beak surface "
        "detail and keeping every anatomical feature (eyes, nose/beak, markings, wing bars, fur patches) "
        "at its exact original pixel position.\n"
        "• TOP-RIGHT quadrant (Camera-Space Normal Map): Matching high-frequency surface micro-relief "
        "camera-space normal map (neutral flat purple-blue #8080FF background, fine directional hair "
        "strands, overlapping feather barbs/rachis shafts, antler ridges, and beak grain encoded as clean "
        "RGB normal vectors, strictly locked 1:1 to every UV island).\n"
        "• BOTTOM-LEFT quadrant (Relative Relief / Height Map): Matching grayscale fine micro-height "
        "map (white = raised hair tufts / feather edges / antler ridges, dark = recessed crevices between "
        "feathers/fur clumps, strictly locked 1:1 to every UV island).\n"
        "• BOTTOM-RIGHT quadrant (PBR Roughness Map): Matching grayscale physical roughness map "
        "(bright light-grey 0.75-0.90 = matte fluffy fur/feathers, medium-grey 0.50-0.65 = sleek coat/"
        "bone antlers/waxy beak, dark 0.12-0.25 = glossy dark eyeballs and wet nose/hoof sheen, strictly "
        "locked 1:1 to every UV island)."
    )


def generate_ref(species: str, *, model: str = DEFAULT_MODEL, backend: str = "rest", dry_run: bool = False) -> dict:
    spec = SPECIES_SPECS[species]
    out_path = WILDLIFE_CACHE_DIR / "refs" / f"{species}_ref.png"
    req = NanoBananaRequest(
        prompt=spec["ref_prompt"],
        input_paths=(),
        model=model,
        aspect_ratio="1:1",
        image_size="2K",
        thinking_level="high",
    )
    res = run_nano_banana(req, out_path, cache_dir=SHARED_CACHE_DIR, backend=backend, dry_run=dry_run)
    print(f"[ref {species}] {res['status']} -> {out_path}", flush=True)
    return {"species": species, **res}


def generate_tripo(species: str, *, force: bool = False, dry_run: bool = False) -> dict:
    spec = SPECIES_SPECS[species]
    ref_path = WILDLIFE_CACHE_DIR / "refs" / f"{species}_ref.png"
    if not ref_path.is_file():
        raise FileNotFoundError(f"Missing studio reference image for {species}: {ref_path}. Run --stage refs first.")
    target_dir = SHARED_TRIPO_DIR / species
    existing = sorted(target_dir.rglob("*.glb")) if target_dir.is_dir() else []
    if existing and not force:
        print(f"[tripo {species}] cached -> {existing[-1]}", flush=True)
        return {"species": species, "status": "cached", "glb": str(existing[-1])}

    cmd = [
        TRIPO_BIN,
        "make",
        str(ref_path),
        "--model",
        spec["tripo_model"],
        "-p",
        "texture=true",
        "-p",
        "pbr=false",
        "-p",
        "texture_quality=detailed",
        "-p",
        "geometry_quality=detailed",
        "-o",
        str(target_dir),
        "--yes",
        "--no-open",
        "--json",
    ]
    if dry_run:
        cmd.append("--dry-run")
    target_dir.mkdir(parents=True, exist_ok=True)
    t0 = time.monotonic()
    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=900)
    if proc.returncode != 0:
        raise RuntimeError(f"Tripo failed for {species} (exit {proc.returncode}): {proc.stderr[-600:] or proc.stdout[-600:]}")
    elapsed = round(time.monotonic() - t0, 1)
    if dry_run:
        return {"species": species, "status": "dry_run", "plan": json.loads(proc.stdout.strip())}
    (target_dir / "tripo-manifest.json").write_text(proc.stdout.strip() + "\n", encoding="utf-8")
    glbs = sorted(target_dir.rglob("*.glb"))
    if not glbs:
        raise RuntimeError(f"Tripo finished for {species} but no GLB found under {target_dir}")
    print(f"[tripo {species}] generated in {elapsed}s -> {glbs[-1]}", flush=True)
    return {"species": species, "status": "generated", "elapsedS": elapsed, "glb": str(glbs[-1])}


def extract_pelt_pbr(
    species: str,
    *,
    raw_pelt_dir: Path | None = None,
    model: str = DEFAULT_MODEL,
    backend: str = "rest",
    dry_run: bool = False,
) -> dict:
    spec = SPECIES_SPECS[species]
    raw_dir = raw_pelt_dir or (WILDLIFE_CACHE_DIR / "raw-pelts")
    raw_path = raw_dir / f"wildlife-{species}-raw.png"
    if not raw_path.is_file():
        raise FileNotFoundError(
            f"Missing raw Cycles-baked UV pelt for {species}: {raw_path}. "
            "Run scripts/bake-wildlife-game-meshes.py --export-raw-pelts first."
        )

    out_cache = WILDLIFE_CACHE_DIR / "pbr" / species
    out_cache.mkdir(parents=True, exist_ok=True)
    pretiled_path = build_pretiled_2x2_input(raw_path, out_cache / f"{species}_input_2x2.png", quadrant_size=1024)
    sheet_path = out_cache / f"{species}_nb3_2x2.png"

    req = NanoBananaRequest(
        prompt=build_uv_pelt_pbr_prompt(spec["desc"]),
        input_paths=(pretiled_path,),
        model=model,
        aspect_ratio="1:1",
        image_size="2K",
        thinking_level="high",
    )
    t0 = time.monotonic()
    res = run_nano_banana(req, sheet_path, cache_dir=SHARED_CACHE_DIR, backend=backend, dry_run=dry_run)
    if dry_run:
        return {"species": species, **res}

    sheet = Image.open(sheet_path).convert("RGB")
    q_alb, q_nrm, q_hgt, q_rgh = split_grid_sheet(sheet, 2, 2)
    master_sz = 1024
    alb_u8 = np.asarray(q_alb.resize((master_sz, master_sz), Image.Resampling.LANCZOS), dtype=np.uint8)
    # NB3 outputs OpenGL tangent-space normals (+X right, +Y up, +Z out); verified via
    # positive height-gradient correlation corr(nx, -dh/dx) > 0 and corr(ny, +dh/dy_img) > 0.
    nrm_u8 = convert_camera_normal_to_opengl(
        np.asarray(q_nrm.resize((master_sz, master_sz), Image.Resampling.LANCZOS), dtype=np.uint8),
        invert_r=False,
        invert_g=False,
        xy_scale=float(spec["normal_xy_scale"]),
        z_floor=0.28,
    )
    hgt_u8 = clean_depth_map(
        np.asarray(q_hgt.convert("L").resize((master_sz, master_sz), Image.Resampling.LANCZOS), dtype=np.uint8)
    )
    raw_rgh = np.asarray(q_rgh.convert("L").resize((master_sz, master_sz), Image.Resampling.LANCZOS), dtype=np.float32) / 255.0
    # Preserve glossy eye/wet-nose dips while preventing unnaturally mirror-like fur/feathers.
    r_lo, r_hi = spec["rough_range"]
    rgh_clamped = np.where(raw_rgh < 0.28, np.clip(raw_rgh, 0.14, 0.28), np.clip(raw_rgh, r_lo, r_hi))
    rgh_u8 = np.clip(np.round(rgh_clamped * 255.0), 0, 255).astype(np.uint8)

    # Save lossless 1024x1024 masters in cache
    Image.fromarray(alb_u8, mode="RGB").save(out_cache / f"{species}_albedo.png", format="PNG")
    Image.fromarray(nrm_u8, mode="RGB").save(out_cache / f"{species}_normal.png", format="PNG")
    Image.fromarray(hgt_u8, mode="L").save(out_cache / f"{species}_height.png", format="PNG")
    Image.fromarray(rgh_u8, mode="L").save(out_cache / f"{species}_roughness.png", format="PNG")

    # Pack runtime game textures under assets/wildlife/game/
    OUT_GAME_TEX_DIR.mkdir(parents=True, exist_ok=True)
    alb_out = OUT_GAME_TEX_DIR / f"wildlife-{species}.jpg"
    Image.fromarray(alb_u8, mode="RGB").save(alb_out, format="JPEG", quality=92, optimize=True)

    detail_rgba = np.empty((master_sz, master_sz, 4), dtype=np.uint8)
    detail_rgba[..., :3] = nrm_u8
    detail_rgba[..., 3] = rgh_u8
    detail_out = OUT_GAME_TEX_DIR / f"wildlife-{species}-detail.webp"
    Image.fromarray(detail_rgba, mode="RGBA").save(detail_out, format="WEBP", quality=92, method=6)

    # Verify strict 1:1 UV registration correlation against Cycles-baked raw UV pelt
    raw_g = np.asarray(Image.open(raw_path).convert("L").resize((master_sz, master_sz), Image.Resampling.LANCZOS), dtype=np.float32)
    alb_g = np.asarray(Image.fromarray(alb_u8).convert("L"), dtype=np.float32)
    corr = float(np.corrcoef(raw_g.ravel(), alb_g.ravel())[0, 1])

    elapsed = round(time.monotonic() - t0, 1)
    print(
        f"[pbr {species}] {res['status']} in {elapsed}s | corr={corr:.3f} | "
        f"albedo={alb_out.stat().st_size / 1024:.1f} KB | detail={detail_out.stat().st_size / 1024:.1f} KB",
        flush=True,
    )
    return {
        "species": species,
        "status": res["status"],
        "elapsedS": elapsed,
        "corr": round(corr, 4),
        "albedoPath": str(alb_out),
        "detailPath": str(detail_out),
    }


def compose_contact_sheet(views_dir: Path, out_png: Path) -> dict:
    """Compose a labeled 4-row x 4-column visual review contact sheet:
      Rows: Deer | Rabbit | Pigeon | Gull
      Cols: 3/4 Hero Render | Profile / Top Render | NB3 De-lit Albedo | NB3 Tangent Normal + Roughness
    """
    from PIL import ImageDraw

    cell = 512
    header_h = 44
    label_w = 136
    cols = ("3/4 Hero 3D (NB3 PBR)", "Profile / Dorsal 3D", "NB3 De-lit Albedo (1K)", "NB3 Normal | Roughness")
    w = label_w + cell * len(cols)
    h = header_h + cell * len(SPECIES_ORDER)
    sheet = Image.new("RGB", (w, h), (22, 25, 31))
    draw = ImageDraw.Draw(sheet)

    for ci, title in enumerate(cols):
        draw.text((label_w + ci * cell + 14, 14), title, fill=(235, 238, 244))

    for ri, sp in enumerate(SPECIES_ORDER):
        y0 = header_h + ri * cell
        draw.text((14, y0 + cell // 2 - 10), sp.upper(), fill=(242, 236, 220))
        v1 = views_dir / f"{sp}_view1.png"
        v2 = views_dir / f"{sp}_view2.png"
        alb = OUT_GAME_TEX_DIR / f"wildlife-{sp}.jpg"
        det = OUT_GAME_TEX_DIR / f"wildlife-{sp}-detail.webp"

        for ci, p in enumerate((v1, v2, alb)):
            if p.is_file():
                im = Image.open(p).convert("RGB").resize((cell, cell), Image.Resampling.LANCZOS)
                sheet.paste(im, (label_w + ci * cell, y0))

        if det.is_file():
            d_im = Image.open(det).convert("RGBA").resize((cell, cell), Image.Resampling.LANCZOS)
            d_arr = np.asarray(d_im, dtype=np.uint8)
            split = np.empty((cell, cell, 3), dtype=np.uint8)
            half = cell // 2
            # Left half: OpenGL tangent normal RGB; Right half: linear roughness grayscale
            split[:, :half] = d_arr[:, :half, :3]
            split[:, half:] = d_arr[:, half:, 3:4]
            split[:, half - 1 : half + 1] = (240, 240, 240)
            sheet.paste(Image.fromarray(split, mode="RGB"), (label_w + 3 * cell, y0))

        draw.line([(0, y0), (w, y0)], fill=(55, 62, 74), width=2)

    out_png = Path(out_png)
    out_png.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(out_png, format="PNG")
    print(f"[sheet] Saved contact sheet -> {out_png} ({w}x{h})", flush=True)
    return {"outPath": str(out_png), "width": w, "height": h}


def main() -> None:
    parser = argparse.ArgumentParser(description="Nano Banana 3 + Tripo H3.1 wildlife game PBR pipeline")
    parser.add_argument("--stage", choices=("refs", "tripo", "pbr", "sheet"), required=True)
    parser.add_argument("--species", default="all", help="Comma-separated subset of deer,rabbit,pigeon,gull or 'all'")
    parser.add_argument("--raw-pelt-dir", type=Path, default=None)
    parser.add_argument("--views-dir", type=Path, default=None)
    parser.add_argument("--sheet-out", type=Path, default=None)
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument("--backend", default="rest", choices=("auto", "rest", "sdk", "cli"))
    parser.add_argument("--force", action="store_true")
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()

    if args.stage == "sheet":
        if not args.views_dir or not args.sheet_out:
            raise SystemExit("--stage sheet requires --views-dir and --sheet-out")
        print(json.dumps(compose_contact_sheet(args.views_dir, args.sheet_out), indent=2))
        return

    load_env_key_into_process()
    selected = list(SPECIES_ORDER) if args.species == "all" else [s.strip().lower() for s in args.species.split(",") if s.strip()]
    for s in selected:
        if s not in SPECIES_SPECS:
            raise SystemExit(f"Unknown species {s!r}; expected subset of {SPECIES_ORDER}")

    results = []
    max_workers = max(1, min(args.workers, len(selected)))
    with ThreadPoolExecutor(max_workers=max_workers) as pool:
        futs = {}
        for sp in selected:
            if args.stage == "refs":
                futs[pool.submit(generate_ref, sp, backend=args.backend, dry_run=args.dry_run)] = sp
            elif args.stage == "tripo":
                futs[pool.submit(generate_tripo, sp, force=args.force, dry_run=args.dry_run)] = sp
            elif args.stage == "pbr":
                futs[pool.submit(extract_pelt_pbr, sp, raw_pelt_dir=args.raw_pelt_dir, backend=args.backend, dry_run=args.dry_run)] = sp
        for fut in as_completed(futs):
            results.append(fut.result())

    results.sort(key=lambda r: SPECIES_ORDER.index(r["species"]))
    print(json.dumps(results, indent=2))


if __name__ == "__main__":
    main()
