#!/usr/bin/env python3
# Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
"""Pipeline 3: Botanical foliage, bark, cane & fruit PBR + translucency baker via Gemini Nano Banana 3.

Shared between Waterworld (`assets/vineyard-continuum/`, `assets/forest-scenery/`) and
Forestmodeler (`../forestmodeler/assets/materials/textures/<species>/`).

Solves the core limitation of Sobel/luminance-filtered single-image bakes:
  - Bark / Trunks / Canes: extracts true geometric furrow normals + relative furrow depth +
    de-lit bark albedo + roughness without misinterpreting lichen, birch lenticels, or baked
    shadows as fake bumps. Supports diameter bands (`0.02 m` smooth twig -> `0.40 m` veteran bole).
  - Leaves / Needles / Fronds: preserves the exact genome/specimen alpha cutout silhouette
    (never overriding `LeafArchetype` lobe/tooth/bristle taxonomy), extracts true venation
    normals + roughness + backlit leaf-thickness/translucency mask, and bleeds foreground RGB
    into alpha=0 texels so GPU mipmaps never develop dark fringes.

Outputs exact 6-channel Forestmodeler filenames (`<prefix>_{albedo,normal,roughness,height,ao,specular}.png`)
plus `foliage_thickness.png` for leaves, and optionally repacks Waterworld's 4 vineyard atlases
via `scripts/pack-vineyard-textures.py`.

Usage:
  python3 scripts/nano-banana-botanical-pbr.py --species oak --surface bark --input ../forestmodeler/assets/materials/ai_source/oak_bark_raw.jpg --out out/nb3-oak --dry-run
  python3 scripts/nano-banana-botanical-pbr.py --species olive --surface leaf --input ../forestmodeler/assets/materials/ai_source/olive_leaf_cutout_raw.jpg --out out/nb3-olive
  python3 scripts/nano-banana-botanical-pbr.py --from-sheet sheet_2x2.png --species olive --surface leaf --alpha-ref ../forestmodeler/assets/materials/textures/olive/foliage_albedo.png --out out/nb3-olive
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
    bleed_rgba_cutout,
    build_pretiled_2x2_input,
    clean_depth_map,
    convert_camera_normal_to_opengl,
    derive_ao_and_specular_from_pbr,
    make_seamless_tile,
    run_nano_banana,
    split_grid_sheet,
)

SURFACE_PREFIX = {
    "bark": "bark",
    "cane": "cane",
    "fruit": "fruit",
    "leaf": "foliage",
}


def build_bark_pbr_prompt(species: str, surface: str = "bark", diameter_m: float | None = None) -> str:
    band = f" at trunk diameter {diameter_m:.2f} m" if diameter_m is not None else ""
    return (
        f"The input image is ALREADY a pre-tiled 2x2 grid containing four identical copies of the same botanical {surface} "
        f"for {species}{band}. Transform EACH quadrant STRICTLY IN PLACE at exact 1:1 pixel coordinates (DO NOT zoom, "
        f"DO NOT crop, DO NOT shift, DO NOT rescale, ZERO margins, ZERO dividing lines, ZERO text labels). Every lenticel, "
        f"peeling flap, fissure, and bark plate MUST stay at the EXACT same (x, y) pixel position inside its quadrant as in the input:\n"
        f"- TOP-LEFT quadrant: De-lit flat-lit {surface} ALBEDO in place (directional sunlight and cast furrow shadows removed; preserve exact pigments and lichen colors).\n"
        f"- TOP-RIGHT quadrant: True geometric camera-space SURFACE NORMAL map in place (+X right: R=(1-nx)/2, +Y up: G=(1+ny)/2, +Z toward viewer: B=(1+nz)/2; flat surface is #8080FF). "
        f"CRITICAL: Represent ONLY true 3D physical ridges, fissures, peeling flaps, plates, and crevices — DO NOT turn flat pigment stains, pale birch bark marks, or flat lichen spots into bumps.\n"
        f"- BOTTOM-LEFT quadrant: Grayscale relative DEPTH / HEIGHT map in place of physical ridges/flaps (white #FFFFFF) vs recessed inner bark/fissures (black #000000).\n"
        f"- BOTTOM-RIGHT quadrant: Grayscale PBR ROUGHNESS map in place (matte dry fibrous bark/lichen = light gray #D0D0D0..#F0F0F0; smoother inner bark/fruit skin = darker gray #505050..#909090)."
    )


def build_leaf_pbr_prompt(species: str, *, use_cutout_alpha: bool = True) -> str:
    bg_rule = (
        "Preserve the EXACT leaf blade silhouette, lobes, serrations, petiole, and 1:1 pixel position in all 4 quadrants on a pure solid black (#000000) background. "
        if use_cutout_alpha
        else "Keep identical 1:1 pixel framing in all 4 quadrants on a pure solid black (#000000) background. "
    )
    return (
        f"The input image is ALREADY a pre-tiled 2x2 grid containing four identical copies of the same botanical leaf specimen "
        f"for {species}. Transform EACH quadrant STRICTLY IN PLACE at exact 1:1 pixel coordinates (DO NOT zoom, DO NOT crop, "
        f"DO NOT shift, ZERO margins, ZERO dividing lines, ZERO text labels). {bg_rule}\n"
        f"- TOP-LEFT quadrant: De-lit flat-lit adaxial leaf ALBEDO in place (remove specular glare and directional shadows; keep true chlorophyll green, midrib, and secondary vein coloration).\n"
        f"- TOP-RIGHT quadrant: Camera-space VENATION SURFACE NORMAL map in place (+X right: R=(1-nx)/2, +Y up: G=(1+ny)/2, +Z toward viewer: B=(1+nz)/2) showing only the raised midrib, lateral veins, and gentle blade camber.\n"
        f"- BOTTOM-LEFT quadrant: Grayscale BACKLIT THICKNESS / TRANSLUCENCY map in place (bright #E0E0E0 = thin translucent inter-vein lamina that passes warm sunlight; dark #303030 = thick opaque woody midrib and petiole; #000000 = background).\n"
        f"- BOTTOM-RIGHT quadrant: Grayscale PBR ROUGHNESS map in place (waxy smooth cuticle = #555555..#858585; fuzzy matte underside/veins = #B0B0B0..#D8D8D8; background = #000000)."
    )


def _extract_alpha_mask(
    albedo_rgb: np.ndarray,
    alpha_ref: Path | None,
    size: int,
    *,
    bg_luma_threshold: int = 12,
) -> np.ndarray:
    """Resolve leaf alpha mask: prefer genome/existing cutout alpha when supplied, else threshold clean black BG."""
    if alpha_ref is not None and alpha_ref.is_file():
        ref_im = Image.open(alpha_ref).convert("RGBA")
        if ref_im.size != (size, size):
            ref_im = ref_im.resize((size, size), Image.Resampling.LANCZOS)
        ref_arr = np.asarray(ref_im, dtype=np.uint8)
        if int(ref_arr[..., 3].min()) < 250:
            return ref_arr[..., 3]
        # Fallback if alpha_ref is a white-background JPG cutout (like forestmodeler ai_source/*_leaf_cutout_raw.jpg):
        rgb = ref_arr[..., :3].astype(np.float32)
        border = np.concatenate([rgb[0], rgb[-1], rgb[:, 0], rgb[:, -1]], axis=0)
        bg = np.median(border, axis=0)
        dist = np.linalg.norm(rgb - bg[None, None, :], axis=-1)
        return np.where(dist > 28.0, 255, 0).astype(np.uint8)

    luma = (
        0.2126 * albedo_rgb[..., 0].astype(np.float32)
        + 0.7152 * albedo_rgb[..., 1].astype(np.float32)
        + 0.0722 * albedo_rgb[..., 2].astype(np.float32)
    )
    return np.where(luma > float(bg_luma_threshold), 255, 0).astype(np.uint8)


def _segment_black_bg_leaf(raw_rgb_u8: np.ndarray) -> tuple[np.ndarray, tuple[float, float, float, float]]:
    """Segment a whole leaf on pure black (#000000) and compute Forestmodeler's exact petiole-centered crop box.

    Matches `forestmodeler/scripts/bake_materialcraft_plant_materials.py::_segment_and_frame_ai_whole_leaf`
    so petiole base lands at U=0.02, V=0.50, apex at U=0.98, preserving `cutoutAspectRatio`.
    """
    rgb_hi = raw_rgb_u8.astype(np.float32) / 255.0
    h_hi, w_hi = rgb_hi.shape[:2]
    max_c = rgb_hi.max(axis=-1)
    plant_sig = np.maximum(max_c, 1.25 * rgb_hi[..., 1] + 0.35 * rgb_hi[..., 0] - 0.25 * rgb_hi[..., 2])
    border_vals = np.concatenate([
        plant_sig[:8, :].ravel(), plant_sig[-8:, :].ravel(),
        plant_sig[:, :8].ravel(), plant_sig[:, -8:].ravel(),
    ])
    bg_floor = float(np.percentile(border_vals, 99.0))
    lo_t = max(bg_floor + 0.035, 0.055)
    hi_t = lo_t + 0.085
    alpha_hi = np.clip((plant_sig - lo_t) / (hi_t - lo_t), 0.0, 1.0)

    fg_mask = alpha_hi > 0.25
    if not fg_mask.any():
        return (alpha_hi * 255.0).astype(np.uint8), (0.0, 0.0, float(w_hi), float(h_hi))
    ys, xs = np.nonzero(fg_mask)
    x0, x1 = int(xs.min()), int(xs.max())
    y0, y1 = int(ys.min()), int(ys.max())
    base_span = max(8, int((x1 - x0) * 0.06))
    base_ys, _ = np.nonzero(fg_mask[:, x0 : x0 + base_span])
    y_attach = float(np.median(base_ys)) if len(base_ys) > 0 else 0.5 * (y0 + y1)
    half_h = max(abs(y_attach - y0), abs(y1 - y_attach)) * 1.04
    span_w = float(x1 - x0)
    pad_x = span_w * 0.025
    crop_x0 = x0 - pad_x
    crop_x1 = x1 + pad_x
    true_aspect = float((crop_x1 - crop_x0) / max(2.0 * half_h, 1.0))
    framed_half_h = (half_h / 0.44) if true_aspect > 6.0 else half_h
    crop_y0 = y_attach - framed_half_h
    crop_y1 = y_attach + framed_half_h
    return np.clip(np.round(alpha_hi * 255.0), 0, 255).astype(np.uint8), (crop_x0, crop_y0, crop_x1, crop_y1)


def _crop_and_resize(im: Image.Image, box_norm: tuple[float, float, float, float], size: int, fill) -> Image.Image:
    """Crop `im` by normalized (x0, y0, x1, y1) box (supporting slight out-of-bounds padding) and resize to (size, size)."""
    w, h = im.size
    x0, y0, x1, y1 = box_norm[0] * w, box_norm[1] * h, box_norm[2] * w, box_norm[3] * h
    # PIL Image.crop pads out-of-bounds areas with 0; for non-zero fill (e.g. neutral normal), paste into padded canvas.
    ix0, iy0 = int(np.floor(x0)), int(np.floor(y0))
    ix1, iy1 = int(np.ceil(x1)), int(np.ceil(y1))
    cw, ch = max(1, ix1 - ix0), max(1, iy1 - iy0)
    canvas = Image.new(im.mode, (cw, ch), fill)
    src_x0, src_y0 = max(0, ix0), max(0, iy0)
    src_x1, src_y1 = min(w, ix1), min(h, iy1)
    if src_x1 > src_x0 and src_y1 > src_y0:
        canvas.paste(im.crop((src_x0, src_y0, src_x1, src_y1)), (src_x0 - ix0, src_y0 - iy0))
    return canvas.resize((size, size), Image.Resampling.LANCZOS)


def decode_botanical_sheet(
    sheet_img: Image.Image,
    *,
    surface: str,
    size: int = 512,
    alpha_ref: Path | None = None,
    invert_normal_r: bool = True,
    normal_xy_scale: float = 0.75,
    normal_z_floor: float = 0.55,
    frame_leaf_cutout: bool = False,
) -> dict[str, np.ndarray]:
    """Decode a 2x2 Nano Banana 3 botanical sheet into Forestmodeler + Waterworld PBR channels."""
    from scipy.ndimage import distance_transform_edt

    q_albedo, q_normal, q_depth, q_rough = split_grid_sheet(sheet_img.convert("RGB"), cols=2, rows=2)

    if surface == "leaf":
        if frame_leaf_cutout:
            # Segment directly from the uncropped source cutout (or TL albedo) and apply identical petiole-centered framing to all 4 quadrants.
            src_rgb = (
                np.asarray(Image.open(alpha_ref).convert("RGB"), dtype=np.uint8)
                if (alpha_ref is not None and alpha_ref.is_file())
                else np.asarray(q_albedo, dtype=np.uint8)
            )
            alpha_hi, (cx0, cy0, cx1, cy1) = _segment_black_bg_leaf(src_rgb)
            sh_h, sh_w = src_rgb.shape[:2]
            box_norm = (cx0 / sh_w, cy0 / sh_h, cx1 / sh_w, cy1 / sh_h)

            alpha_im = _crop_and_resize(Image.fromarray(alpha_hi, mode="L"), box_norm, size, 0)
            alpha = np.asarray(alpha_im, dtype=np.uint8)
            alb_rgb = np.asarray(_crop_and_resize(q_albedo, box_norm, size, (0, 0, 0)), dtype=np.uint8)
            # Clean normal quadrant BEFORE cropping so black #000000 background never bleeds into edge normals!
            nrm_q = np.asarray(q_normal, dtype=np.uint8)
            # Resize alpha_hi to quadrant resolution to mask valid interior leaf normals
            a_q = np.asarray(Image.fromarray(alpha_hi, mode="L").resize(q_normal.size, Image.Resampling.BILINEAR), dtype=np.uint8)
            valid_n = (a_q >= 180) & (nrm_q[..., 2] >= 120)
            if valid_n.any() and not valid_n.all():
                _, idx = distance_transform_edt(~valid_n, return_indices=True)
                nrm_q = np.where(valid_n[:, :, None], nrm_q, nrm_q[idx[0], idx[1]])
            nrm_raw = np.asarray(_crop_and_resize(Image.fromarray(nrm_q, mode="RGB"), box_norm, size, (128, 128, 255)), dtype=np.uint8)
            dep_raw = np.asarray(_crop_and_resize(q_depth.convert("L"), box_norm, size, 0), dtype=np.uint8)
            rgh_raw = np.asarray(_crop_and_resize(q_rough.convert("L"), box_norm, size, 160), dtype=np.uint8)
        else:
            alb_rgb = np.asarray(q_albedo.resize((size, size), Image.Resampling.LANCZOS), dtype=np.uint8)
            nrm_raw = np.asarray(q_normal.resize((size, size), Image.Resampling.LANCZOS), dtype=np.uint8)
            dep_raw = np.asarray(q_depth.convert("L").resize((size, size), Image.Resampling.LANCZOS), dtype=np.uint8)
            rgh_raw = np.asarray(q_rough.convert("L").resize((size, size), Image.Resampling.LANCZOS), dtype=np.uint8)
            alpha = _extract_alpha_mask(alb_rgb, alpha_ref, size)
            # Strip any black-background pixels that slipped inside the antialiased rim before normal conversion
            valid_n = (alpha >= 180) & (nrm_raw[..., 2] >= 120)
            if valid_n.any() and not valid_n.all():
                _, idx = distance_transform_edt(~valid_n, return_indices=True)
                nrm_raw = np.where(valid_n[:, :, None], nrm_raw, nrm_raw[idx[0], idx[1]])

        # Un-premultiply antialiased rim pixels gently to strip any dark fringe before RGB edge-bleed
        a_f = alpha.astype(np.float32) / 255.0
        rim = (a_f > 0.06) & (a_f < 0.92)
        if rim.any():
            unp = np.clip(alb_rgb.astype(np.float32) / np.maximum(a_f[:, :, None], 0.35), 0.0, 255.0).astype(np.uint8)
            alb_rgb = np.where(rim[:, :, None], unp, alb_rgb)

        rgba = np.dstack([alb_rgb, alpha])
        albedo_rgba = bleed_rgba_cutout(rgba, alpha_threshold=96)

        normal = convert_camera_normal_to_opengl(
            nrm_raw, invert_r=invert_normal_r, xy_scale=normal_xy_scale, z_floor=normal_z_floor
        )
        fg = alpha >= 16
        neutral_n = np.array([128, 128, 255], dtype=np.uint8)
        normal = np.where(fg[:, :, None], normal, neutral_n[None, None, :])

        thickness = clean_depth_map(dep_raw, alpha_mask=alpha, erode_px=1)
        height = np.where(fg, (255 - thickness).astype(np.uint8), np.uint8(0))
        rough = np.where(fg, np.clip(rgh_raw, 40, 235).astype(np.uint8), np.uint8(160))
        ao, specular = derive_ao_and_specular_from_pbr(height, rough, ao_floor=0.72, spec_high=0.38)
        ao = np.where(fg, ao, np.uint8(255))
        specular = np.where(fg, specular, np.uint8(64))
        return {
            "albedo": albedo_rgba,
            "normal": normal,
            "roughness": rough,
            "height": height,
            "ao": ao,
            "specular": specular,
            "thickness": thickness,
        }

    # Seamless bark, cane, or fruit surface
    alb_rgb = np.asarray(q_albedo.resize((size, size), Image.Resampling.LANCZOS), dtype=np.uint8)
    nrm_raw = np.asarray(q_normal.resize((size, size), Image.Resampling.LANCZOS), dtype=np.uint8)
    dep_raw = np.asarray(q_depth.convert("L").resize((size, size), Image.Resampling.LANCZOS), dtype=np.uint8)
    rgh_raw = np.asarray(q_rough.convert("L").resize((size, size), Image.Resampling.LANCZOS), dtype=np.uint8)
    albedo = make_seamless_tile(alb_rgb, size=size, delight_strength=0.45, is_normal=False)
    normal = convert_camera_normal_to_opengl(
        nrm_raw, invert_r=invert_normal_r, xy_scale=normal_xy_scale, z_floor=normal_z_floor
    )
    normal = make_seamless_tile(normal, size=size, is_normal=True)
    height = make_seamless_tile(clean_depth_map(dep_raw), size=size, is_normal=False)
    rough = make_seamless_tile(rgh_raw, size=size, is_normal=False)
    ao, specular = derive_ao_and_specular_from_pbr(height, rough, ao_floor=0.58, spec_high=0.30)
    return {
        "albedo": albedo,
        "normal": normal,
        "roughness": rough,
        "height": height,
        "ao": ao,
        "specular": specular,
    }


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--species", required=True, help="Species key (e.g. oak, olive, grapevine, ceiba, birch)")
    ap.add_argument("--surface", required=True, choices=("bark", "cane", "fruit", "leaf"))
    ap.add_argument("--input", type=Path, default=None, help="Source botanical photo or forestmodeler ai_source JPG/PNG")
    ap.add_argument("--alpha-ref", type=Path, default=None, help="Optional genome/existing cutout PNG to preserve exact leaf alpha")
    ap.add_argument("--diameter-m", type=float, default=None, help="Optional trunk diameter band in metres (e.g. 0.02, 0.10, 0.40)")
    ap.add_argument("--out", type=Path, required=True, help="Output directory (e.g. ../forestmodeler/assets/materials/textures/olive)")
    ap.add_argument("--size", type=int, default=512, help="Output channel size (default: 512 for bark/fruit, 256/512 for leaf)")
    ap.add_argument("--model", default=DEFAULT_MODEL)
    ap.add_argument("--backend", default="auto", choices=("auto", "sdk", "rest", "cli"))
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--from-sheet", type=Path, default=None, help="Replay an existing 2x2 botanical shader sheet PNG")
    args = ap.parse_args(argv)

    if args.from_sheet is None and args.input is None:
        ap.error("Specify --input <botanical_image> or --from-sheet <sheet_2x2.png>")

    prefix = SURFACE_PREFIX[args.surface]
    args.out.mkdir(parents=True, exist_ok=True)
    sheet_path = args.out / f"{prefix}_nb3_2x2.png"

    prompt = (
        build_leaf_pbr_prompt(args.species)
        if args.surface == "leaf"
        else build_bark_pbr_prompt(args.species, surface=args.surface, diameter_m=args.diameter_m)
    )
    pretiled_input = (
        build_pretiled_2x2_input(args.input, args.out / f"{prefix}_input_2x2.png", quadrant_size=1024)
        if args.input is not None
        else None
    )
    req = NanoBananaRequest(
        prompt=prompt,
        input_paths=(pretiled_input,) if pretiled_input is not None else (),
        model=args.model,
        aspect_ratio="1:1",
        image_size="2K",
        thinking_level="high",
    )
    res = run_nano_banana(req, sheet_path, backend=args.backend, dry_run=args.dry_run, from_image=args.from_sheet)
    if res["status"] == "dry_run":
        print(json.dumps({"species": args.species, "surface": args.surface, **res}, indent=2))
        return 0

    maps = decode_botanical_sheet(
        Image.open(sheet_path),
        surface=args.surface,
        size=args.size,
        alpha_ref=args.alpha_ref or args.input,
        normal_xy_scale=0.65 if args.surface == "leaf" else 0.72,
        normal_z_floor=0.70 if args.surface == "leaf" else 0.55,
    )
    saved: dict[str, str] = {}
    for ch, arr in maps.items():
        p = args.out / f"{prefix}_{ch}.png"
        mode = "RGBA" if (arr.ndim == 3 and arr.shape[2] == 4) else ("RGB" if arr.ndim == 3 else "L")
        Image.fromarray(arr, mode=mode).save(p, format="PNG")
        saved[ch] = str(p)

    summary = {
        "species": args.species,
        "surface": args.surface,
        "diameterM": args.diameter_m,
        "size": args.size,
        "maps": saved,
        "provenance": res,
    }
    (args.out / f"{prefix}_nb3_manifest.json").write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(summary, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
