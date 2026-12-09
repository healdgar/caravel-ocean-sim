#!/usr/bin/env python3
# Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
"""Batch 2K lossless Gemini Nano Banana 3 semantic `_REGION` upgrade across all 12 Waterworld humans.

Reads the canonical 3D-eyeball source fits from `.tripo/1550-hd/fit-eyeballs/*.glb`, copies each
non-destructively into `.tripo/1550-hd/fit-nb3/<name>.glb`, renders a full-color 6-view
orthographic turnaround sheet (front/back/left/right/face closeup/top), calls `gemini-nano-banana-3`
at 2K lossless PNG (`3:2`, `thinking_level="high"`), back-projects semantic labels via triangle-centroid
Z-buffer voting, hard-pins all physical 3D eyeball vertices (`UV.y >= 0.775`) to `PAINT (0)`,
and generates a 12-row Before vs. After visual review sheet.

After visual review, rebake desktop + mobile continuum packs with:
  node scripts/prepare-crew-continuum.mjs --fits=.tripo/1550-hd/fit-nb3
  node scripts/prepare-mobile-continuum.mjs --only=crew
"""
from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
import importlib.util
import json
from pathlib import Path
import shutil
import sys
import time

import numpy as np
from PIL import Image

SCRIPTS_DIR = Path(__file__).resolve().parent
WATERWORLD_ROOT = SCRIPTS_DIR.parent
sys.path.insert(0, str(SCRIPTS_DIR))

from nano_banana_pbr import DEFAULT_CACHE_DIR, DEFAULT_MODEL, NanoBananaRequest, run_nano_banana

_cm_spec = importlib.util.spec_from_file_location("nb3_crew_masks", SCRIPTS_DIR / "nano-banana-crew-masks.py")
_cm = importlib.util.module_from_spec(_cm_spec)
sys.modules["nb3_crew_masks"] = _cm
_cm_spec.loader.exec_module(_cm)

DEFAULT_SRC_FITS = WATERWORLD_ROOT / ".tripo" / "1550-hd" / "fit-eyeballs"
DEFAULT_DST_FITS = WATERWORLD_ROOT / ".tripo" / "1550-hd" / "fit-nb3"
OUT_CACHE = DEFAULT_CACHE_DIR / "crew-masks"

REGION_VIS_COLORS = np.array([
    [255, 0, 255],    # 0 PAINT (belts, shoes, leather, armor, jewelry, eyes)
    [0, 102, 255],    # 1 SHIRT (upper garment)
    [0, 204, 68],     # 2 TROUSERS (lower garment / skirt / breechcloth)
    [255, 204, 102],  # 3 SKIN (bare human skin)
    [0, 238, 255],    # 4 HAIR
], dtype=np.uint8)

# Brief cultural garment notes so Nano Banana 3 never hallucinates European clothes onto bare-skinned figures.
BODY_NOTES: dict[str, str] = {
    "algonquian-female": "16th-century Indigenous Algonquian woman wearing deerskin dress/tunic, wrap skirt, beadwork/necklace, belt, and moccasins (keep bare skin #FFCC66, beadwork/belt/moccasins #FF00FF).",
    "algonquian-male": "16th-century Indigenous Algonquian man with bare upper torso/arms (keep ALL bare chest/shoulders/arms/face strictly #FFCC66 — do NOT invent a shirt!), breechcloth/leggings (#00CC44), leather belt/pouch/necklaces/moccasins/body paint (#FF00FF).",
    "andean-female": "16th-century Andean woman wearing woven wrap dress/shawl (lliclla/acsu), sash/belt, sandals, and silver tupu pin (upper shawl/bodice #0066FF, lower skirt #00CC44, sash/pin/sandals #FF00FF, bare face/hands #FFCC66).",
    "andean-male": "16th-century Andean man wearing woven tunic (uncu) (#0066FF), lower breeches/wrap (#00CC44), woven sash/pouch/sandals (#FF00FF), bare face/arms/legs (#FFCC66).",
    "captain": "1550s Iberian Master Navigator wearing slashed doublet & ruff collar (#0066FF), pumpkin hose & stockings (#00CC44), leather belt/buckle/dagger/astrolabe/boots (#FF00FF), bare bald head/face/hands (#FFCC66).",
    "caribbean-female": "16th-century Indigenous Taíno/Caribbean woman with bare upper torso or light woven band (keep ALL bare skin strictly #FFCC66 — never invent a shirt over bare skin!), woven cotton nagua skirt (#00CC44), shell bead jewelry/belt/body paint/anklets (#FF00FF).",
    "caribbean-male": "16th-century Indigenous Taíno/Caribbean man with bare chest/arms/legs (keep ALL bare skin strictly #FFCC66 — do NOT invent a shirt!), woven loincloth/breechcloth (#00CC44), bead necklace/armbands/belt/body paint (#FF00FF).",
    "maya-female": "16th-century Maya woman wearing woven huipil blouse (#0066FF), wrapped corte skirt (#00CC44), embroidered sash/jade jewelry/sandals (#FF00FF), bare face/arms/feet (#FFCC66).",
    "maya-male": "16th-century Maya man wearing woven cotton tunic/mantle (#0066FF if worn, else bare skin #FFCC66), loincloth/wrap (#00CC44), leather/woven sash, jewelry, sandals (#FF00FF).",
    "sailor-male": "1550s Iberian mariner wearing linen shirt/jerkin (#0066FF), sailor slops/trousers (#00CC44), leather belt/pouch/knife/shoes (#FF00FF), bare head/face/forearms/hands/bare feet if barefoot (#FFCC66).",
    "soldier": "1550s Iberian tercio soldier wearing cloth doublet/sleeves (#0066FF), breeches/hose (#00CC44), steel cuirass/pauldrons/metal armor/leather belts/pouches/boots (#FF00FF), bare head/face/hands (#FFCC66).",
    "villager-female": "1550s Iberian coastal townswoman wearing linen bodice/blouse/apron top (#0066FF), long woven skirt (#00CC44), leather belt/pouch/lacing/shoes (#FF00FF), bare head/face/neck/forearms/hands (#FFCC66).",
}


def build_body_prompt(name: str) -> str:
    note = BODY_NOTES.get(name, f"16th-century historical figure ({name}).")
    return (
        f"Edit/transform this exact 3x2 orthographic character turnaround sheet ({note}) into a STRICTLY pixel-aligned "
        f"flat semantic ID segmentation mask PNG (3:2 aspect ratio, 6 panels: front, back, left, right, face closeup, top). "
        f"Preserve EXACT pixel silhouettes, poses, framing, and panel positions with ZERO shifting, ZERO scaling, ZERO shading, "
        f"ZERO gradients, ZERO outlines, and ZERO text labels. Keep labels strictly consistent across all 6 views.\n"
        f"CRITICAL: NEVER invent a shirt or trousers over bare skin! Paint every pixel using ONLY these exact flat hex colors:\n"
        f"- Background (empty space outside character): {_cm.CREW_MASK_PALETTE['background']}\n"
        f"- Bare human skin (bald head, face, neck, bare chest/torso, bare arms/hands, bare legs/feet): {_cm.CREW_MASK_PALETTE['skin']}\n"
        f"- Eyelids and immediate eye socket / orbital rim: {_cm.CREW_MASK_PALETTE['eyelid_orbit']}\n"
        f"- Lips / mouth: {_cm.CREW_MASK_PALETTE['lips']}\n"
        f"- Upper cloth garment ONLY where actually worn (shirt, doublet, blouse, tunic, ruff collar, cloth sleeves): {_cm.CREW_MASK_PALETTE['shirt']}\n"
        f"- Lower cloth garment (trousers, breeches, pumpkin hose, stockings, skirt, loincloth/breechcloth): {_cm.CREW_MASK_PALETTE['trousers']}\n"
        f"- Leather, belts, sashes, pouches, buckles, boots/shoes/sandals/moccasins, steel/metal armor plates, jewelry, beadwork, weapons, tattoos/body paint: {_cm.CREW_MASK_PALETTE['leather_trim']}\n"
        f"- Painted eyebrows or stubble on face: {_cm.CREW_MASK_PALETTE['hair_brow']}"
    )


def _render_region_front_preview(mesh: dict, regions: np.ndarray, cam, tile_size: int = 256) -> Image.Image:
    """Render a front-view visual check of vertex `_REGION` assignments using REGION_VIS_COLORS."""
    P = mesh["positions"]
    N = mesh["normals"]
    cam_f = np.array(cam.forward, dtype=np.float32)
    keep = (N @ cam_f) > -0.15
    pts = P[keep]
    cols = REGION_VIS_COLORS[np.clip(regions[keep], 0, 4)]
    sx, sy, sz = _cm.project_vertices(pts, cam, tile_size)
    ix = np.floor(sx).astype(np.int32)
    iy = np.floor(sy).astype(np.int32)
    inb = (ix >= 0) & (ix < tile_size) & (iy >= 0) & (iy < tile_size)
    ix, iy, sz, cols = ix[inb], iy[inb], sz[inb], cols[inb]
    order = np.argsort(sz, kind="mergesort")
    img = np.zeros((tile_size, tile_size, 3), dtype=np.uint8)
    img[iy[order], ix[order]] = cols[order]
    return Image.fromarray(img, mode="RGB")


def process_one_body(
    src_glb: Path,
    dst_dir: Path,
    *,
    tile_size: int = 512,
    model: str = DEFAULT_MODEL,
    backend: str = "rest",
    dry_run: bool = False,
) -> dict:
    name = src_glb.stem
    t0 = time.monotonic()
    work = OUT_CACHE / name
    work.mkdir(parents=True, exist_ok=True)

    mesh = _cm.read_glb_mesh(src_glb)
    old_regions = mesh["region_info"][0][:, 0].copy()

    sheet, cams, zbufs = _cm.render_turnaround_sheet(mesh, tile_size=tile_size)
    turnaround_path = work / "turnaround_6view.png"
    sheet.save(turnaround_path, format="PNG")

    req = NanoBananaRequest(
        prompt=build_body_prompt(name),
        input_paths=(turnaround_path,),
        model=model,
        aspect_ratio="3:2",
        image_size="2K",
        thinking_level="high",
    )
    mask_path = work / "semantic_mask_sheet.png"
    res = run_nano_banana(req, mask_path, backend=backend, dry_run=dry_run)
    if dry_run:
        return {"name": name, "status": "dry_run", "turnaround": str(turnaround_path), "provenance": res}

    mask_im = Image.open(mask_path).convert("RGB")
    # Measure 6-view silhouette IoU
    a_in = np.asarray(sheet)
    a_mk = np.asarray(mask_im.resize(sheet.size, Image.Resampling.NEAREST))
    fg_in = a_in.max(axis=-1) > 10
    fg_mk = a_mk.max(axis=-1) > 25
    iou = float(np.logical_and(fg_in, fg_mk).sum() / max(1, np.logical_or(fg_in, fg_mk).sum()))

    proj = _cm.backproject_sheet_to_vertices(
        mesh["positions"], mesh["normals"], mesh["faces"], mask_im, cams, zbufs, uvs=mesh["uvs"]
    )
    new_regions = proj["regions"]

    # Double-check hard eyeball invariant: every vertex with UV.y >= 0.775 MUST be PAINT (0)
    eye_mask = mesh["uvs"][:, 1] >= 0.775
    assert int((new_regions[eye_mask] != _cm.PAINT).sum()) == 0, f"{name}: eyeball vertices were not PAINT!"

    # Save submasks & write non-destructive copy in dst_dir
    np.save(work / "regions.npy", new_regions)
    np.savez_compressed(
        work / "submasks.npz",
        regions=new_regions,
        class_idx=proj["class_idx"],
        orbit_mask=proj["orbit_mask"],
        lips_mask=proj["lips_mask"],
        leather_trim_mask=proj["leather_trim_mask"],
    )
    dst_dir.mkdir(parents=True, exist_ok=True)
    dst_glb = dst_dir / src_glb.name
    shutil.copyfile(src_glb, dst_glb)
    _cm.write_glb_regions(dst_glb, new_regions)

    # Render compact 256px review strip: [Color Front | NB3 Mask Front | Old _REGION | New _REGION]
    front_color = sheet.crop((0, 0, tile_size, tile_size)).resize((256, 256), Image.Resampling.LANCZOS)
    mw, mh = mask_im.size
    front_mask = mask_im.crop((0, 0, mw // 3, mh // 2)).resize((256, 256), Image.Resampling.NEAREST)
    front_old = _render_region_front_preview(mesh, old_regions, cams[0], tile_size=256)
    front_new = _render_region_front_preview(mesh, new_regions, cams[0], tile_size=256)
    strip = Image.new("RGB", (256 * 4, 256))
    strip.paste(front_color, (0, 0))
    strip.paste(front_mask, (256, 0))
    strip.paste(front_old, (512, 0))
    strip.paste(front_new, (768, 0))
    strip.save(work / "review_strip.png", format="PNG")

    old_shares = [round(float((old_regions == i).mean()) * 100.0, 1) for i in range(5)]
    new_shares = [round(float((new_regions == i).mean()) * 100.0, 1) for i in range(5)]
    elapsed = round(time.monotonic() - t0, 1)
    print(
        f"[{name:18s}] {elapsed:5.1f}s | {res['status']:10s} | IoU={iou:.3f} | seen={float(proj['seen_ratio'][0]):.3f} | "
        f"eyeV={int(eye_mask.sum())} | old={old_shares} -> new={new_shares}",
        flush=True,
    )
    return {
        "name": name,
        "elapsedS": elapsed,
        "status": res["status"],
        "iou": round(iou, 4),
        "seenRatio": round(float(proj["seen_ratio"][0]), 4),
        "eyeballVerts": int(eye_mask.sum()),
        "orbitVerts": int(proj["orbit_mask"].sum()),
        "lipVerts": int(proj["lips_mask"].sum()),
        "oldShares": old_shares,
        "newShares": new_shares,
        "stripPath": str(work / "review_strip.png"),
        "dstGlb": str(dst_glb),
    }


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--src", type=Path, default=DEFAULT_SRC_FITS)
    ap.add_argument("--dst", type=Path, default=DEFAULT_DST_FITS)
    ap.add_argument("--only", default="", help="Optional comma-separated body names")
    ap.add_argument("--workers", type=int, default=3)
    ap.add_argument("--tile-size", type=int, default=512)
    ap.add_argument("--model", default=DEFAULT_MODEL)
    ap.add_argument("--backend", default="rest", choices=("auto", "sdk", "rest", "cli"))
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--contact-out", type=Path, default=None)
    args = ap.parse_args(argv)

    glbs = sorted(args.src.glob("*.glb"))
    if args.only.strip():
        allow = {x.strip() for x in args.only.split(",") if x.strip()}
        glbs = [g for g in glbs if g.stem in allow]
    if not glbs:
        raise SystemExit(f"No GLBs found in {args.src}")

    results: dict[str, dict] = {}
    with ThreadPoolExecutor(max_workers=max(1, args.workers)) as pool:
        futs = {
            pool.submit(
                process_one_body,
                g,
                args.dst,
                tile_size=args.tile_size,
                model=args.model,
                backend=args.backend,
                dry_run=args.dry_run,
            ): g.stem
            for g in glbs
        }
        for fut in as_completed(futs):
            stem = futs[fut]
            results[stem] = fut.result()

    if not args.dry_run and args.contact_out is not None:
        ordered = [results[k] for k in sorted(results)]
        plate = Image.new("RGB", (256 * 4, 256 * len(ordered)))
        for idx, rec in enumerate(ordered):
            plate.paste(Image.open(rec["stripPath"]), (0, idx * 256))
        args.contact_out.parent.mkdir(parents=True, exist_ok=True)
        # Resize to compact review sheet (1024 x 1536)
        plate.resize((plate.width, plate.height // 2), Image.Resampling.LANCZOS).save(args.contact_out, format="PNG")
        print(f"Wrote 12-body review contact sheet -> {args.contact_out}", flush=True)

    OUT_CACHE.mkdir(parents=True, exist_ok=True)
    summary_path = OUT_CACHE / "crew_batch_summary.json"
    summary_path.write_text(json.dumps({k: results[k] for k in sorted(results)}, indent=2) + "\n", encoding="utf-8")
    print(f"Wrote summary -> {summary_path}", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
