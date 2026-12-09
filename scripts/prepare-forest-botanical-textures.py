#!/usr/bin/env python3
# Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
"""Propagate Batch 3 Nano Banana 3 botanical PBR + thickness maps into Waterworld's 4 wild forest packs.

Reads strictly read-only from:
  - /Users/alexwall/dev/forestmodeler/assets/materials/textures/<species>/
      bark_{albedo,normal,roughness,height}.png (512x512)
      foliage_{albedo,normal,roughness,thickness}.png (512x512)
  - /Users/alexwall/dev/waterworld/.cache/nano-banana-3/botanical-masters/palm/foliage/foliage_nb3_2x2.png
      (and forestmodeler ai_source/palm_leaf_cutout_raw.jpg for full-V coconut pinna framing
       matching Waterworld's 17.5:1 3D palm leaflet quads)

Writes canonical PNG maps and updated SHA-256 receipts into:
  - assets/forest-scenery/saba/
  - assets/forest-scenery/portugal/
  - assets/forest-scenery/northern/
  - assets/forest-scenery/subtropical/

Channel contracts preserved strictly (verified by tests/forest-surfaces.test.mjs & tests/forest-genomic-foliage.test.mjs):
  - Bark: 512x1024 RGBA (square 512x512 seamless tile stacked 2x vertically for 1:2 stem UVs),
    true OpenGL tangent normals (+X right, +Y up, +Z out), calibrated bark roughness inside the
    shader's active [0.72, 0.98] window so micro-relief never flat-clips.
  - Foliage: 256x256 RGBA sRGB albedo with foreground RGB edge-bleed into alpha==0 texels;
    256x256 RGBA linear normal with true OpenGL tangent venation/needle normals in RGB and
    per-pixel cuticle roughness + foliage_thickness woody-midrib cue in A (< 254 so < 0.995
    triggers per-texel roughness in js/forest-scenery.js and scripts/prepare-forest-surfaces.py).
  - Larch (northern): 7-tuft shoot spray composited via OpenGL-normal-rotated tufted_spray.
  - Shared species keep identical bytes across saba / portugal / northern for surface reuse
    and tests/forest-genomic-foliage.test.mjs SHA-256 parity.

After running this script, rebuild compressed GPU surface arrays and subtropical continuum:
  python3 scripts/prepare-forest-surfaces.py saba --builtin
  python3 scripts/prepare-forest-surfaces.py portugal --builtin --reuse saba
  python3 scripts/prepare-forest-surfaces.py northern --builtin --reuse portugal
  python3 scripts/prepare-forest-surfaces.py subtropical --builtin
  node scripts/prepare-forest-continuum.mjs subtropical
"""
from __future__ import annotations

import argparse
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import sys

import numpy as np
from PIL import Image, ImageDraw
from scipy.ndimage import distance_transform_edt, gaussian_filter

SCRIPTS_DIR = Path(__file__).resolve().parent
WATERWORLD_ROOT = SCRIPTS_DIR.parent
DEFAULT_FM_ROOT = Path("/Users/alexwall/dev/forestmodeler")
DEFAULT_MASTERS_DIR = Path("/Users/alexwall/dev/waterworld/.cache/nano-banana-3/botanical-masters")

sys.path.insert(0, str(SCRIPTS_DIR))
from nano_banana_pbr import (
    bleed_rgba_cutout,
    clean_depth_map,
    convert_camera_normal_to_opengl,
    split_grid_sheet,
)

_bot_spec = importlib.util.spec_from_file_location("nb3_bot_pbr", SCRIPTS_DIR / "nano-banana-botanical-pbr.py")
_bot = importlib.util.module_from_spec(_bot_spec)
sys.modules["nb3_bot_pbr"] = _bot
_bot_spec.loader.exec_module(_bot)

ALL_SPECIES = (
    "oak", "maple", "birch", "elm", "chestnut", "blueberry",
    "fir", "larch", "royal_palm", "palm", "ceiba", "mangrove",
)

# Active bark roughness windows inside js/wgsl/forest-continuum.js's clamp(..., 0.72, 0.98)
# so NB3 furrow/plate/blister/lenticel contrast is preserved without flat-clipping.
BARK_ROUGHNESS_RANGE: dict[str, tuple[float, float]] = {
    "birch": (0.73, 0.89),
    "ceiba": (0.73, 0.89),
    "fir": (0.74, 0.90),
    "royal_palm": (0.75, 0.92),
    "maple": (0.75, 0.93),
    "larch": (0.75, 0.93),
    "mangrove": (0.75, 0.93),
    "blueberry": (0.76, 0.93),
    "oak": (0.77, 0.95),
    "chestnut": (0.77, 0.95),
    "elm": (0.77, 0.95),
    "palm": (0.77, 0.95),
}

# Biological leaf cuticle roughness ranges calibrated to js/wgsl/forest-continuum.js
# (wet = clamp((1 - roughness) * 0.42 * (0.35 + 0.65 * exposure), 0, 0.36)).
# Stays strictly <= 0.94 (< 0.995) so per-texel roughness always activates.
LEAF_ROUGHNESS_RANGE: dict[str, tuple[float, float]] = {
    "mangrove": (0.44, 0.80),
    "royal_palm": (0.45, 0.80),
    "palm": (0.46, 0.82),
    "blueberry": (0.46, 0.82),
    "birch": (0.48, 0.85),
    "chestnut": (0.48, 0.85),
    "ceiba": (0.48, 0.85),
    "oak": (0.50, 0.88),
    "maple": (0.50, 0.88),
    "elm": (0.50, 0.88),
    "fir": (0.48, 0.88),
    "larch": (0.48, 0.88),
}

# Subtle biological 3-archetype variation matching existing broadleaf & palm packs.
# Conifer sprays (fir, larch) stay identical across 0/1/2 for compact surface layer sharing.
LEAF_VARIANTS = (
    ((1.00, 1.00, 1.00), 1.000),  # foliage_0: base
    ((1.04, 1.02, 0.94), 0.940),  # foliage_1: sun-lit warmer, slightly waxier
    ((0.94, 0.97, 1.03), 1.045),  # foliage_2: shade-side cooler, slightly matter
)

UNIFORM_CONIFERS = {"fir", "larch"}

# Species without a FOREST_BARK[sp].bark override in js/forest-bark.js are checked directly
# by tests/forest-surfaces.test.mjs for realistic bark chromaticity & brightness.
UNGRADED_BARK_SPECIES = {"maple", "birch", "elm", "royal_palm", "palm", "ceiba", "mangrove"}


def encode_png(arr: np.ndarray) -> bytes:
    mode = "RGBA" if (arr.ndim == 3 and arr.shape[2] == 4) else ("RGB" if arr.ndim == 3 else "L")
    buf = io.BytesIO()
    Image.fromarray(arr, mode=mode).save(buf, format="PNG", optimize=True)
    return buf.getvalue()


def sha256_hex(raw: bytes) -> str:
    return hashlib.sha256(raw).hexdigest()


def linear_from_srgb(u8: np.ndarray) -> np.ndarray:
    c = u8.astype(np.float64) / 255.0
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def flip_normal_r_and_renormalize(normal_rgb_u8: np.ndarray, *, flip_r: bool = True, z_floor: float = 0.25) -> np.ndarray:
    """Recover true OpenGL tangent-space normals (+X right, +Y up, +Z out) and unit-renormalize."""
    f = normal_rgb_u8[..., :3].astype(np.float32) / 127.5 - 1.0
    if flip_r:
        f[..., 0] = -f[..., 0]
    f[..., 2] = np.maximum(f[..., 2], float(z_floor))
    inv = 1.0 / np.maximum(np.linalg.norm(f, axis=-1, keepdims=True), 1e-6)
    f *= inv
    return np.clip(np.round((f * 0.5 + 0.5) * 255.0), 0, 255).astype(np.uint8)


def calibrate_bark_roughness(rough_u8: np.ndarray, lo: float, hi: float) -> np.ndarray:
    """Map NB3 bark roughness into [lo, hi] while preserving full furrow/ridge/blister contrast."""
    r = rough_u8.astype(np.float32)
    p2, p98 = np.percentile(r, [2.0, 98.0])
    if p98 - p2 < 4.0:
        t = np.full_like(r, 0.5)
    else:
        t = np.clip((r - p2) / (p98 - p2), 0.0, 1.0)
    mapped = lo + t * (hi - lo)
    return np.clip(np.round(mapped * 255.0), 184, 248).astype(np.uint8)


def calibrate_leaf_roughness(
    rough_u8: np.ndarray,
    thickness_u8: np.ndarray,
    alpha_u8: np.ndarray,
    lo: float,
    hi: float,
) -> np.ndarray:
    """Combine NB3 foliage roughness (78%) and woody midrib/vein opacity from foliage_thickness (22%).

    Fills alpha==0 exterior from nearest valid interior texel so mip/bilinear taps along the leaf rim
    never read uncalibrated exterior roughness, and keeps all values <= 242 (< 0.995).
    """
    fg = alpha_u8 >= 128
    r = rough_u8.astype(np.float32)
    if fg.any():
        p5, p95 = np.percentile(r[fg], [5.0, 95.0])
    else:
        p5, p95 = 0.0, 255.0
    if p95 - p5 < 4.0:
        r_norm = np.full_like(r, 0.5)
    else:
        r_norm = np.clip((r - p5) / (p95 - p5), 0.0, 1.0)

    # Low thickness = thick opaque woody midrib/petiole/twig -> rougher/matte;
    # High thickness = thin translucent lamina -> smoother/waxier cuticle.
    woody = np.clip(1.0 - thickness_u8.astype(np.float32) / 255.0, 0.0, 1.0)
    combined = np.clip(0.78 * r_norm + 0.22 * woody, 0.0, 1.0)
    mapped = np.clip(np.round((lo + combined * (hi - lo)) * 255.0), 100, 242).astype(np.uint8)

    if fg.any() and not fg.all():
        _, idx = distance_transform_edt(~fg, return_indices=True)
        mapped = np.where(fg, mapped, mapped[idx[0], idx[1]])
    return mapped


def build_bark_512x1024(tex_dir: Path, species: str) -> dict[str, bytes]:
    """Build canonical 512x1024 RGBA bark albedo, OpenGL normal, and calibrated roughness PNGs."""
    alb_512 = np.asarray(Image.open(tex_dir / "bark_albedo.png").convert("RGB"), dtype=np.uint8)
    nrm_raw = np.asarray(Image.open(tex_dir / "bark_normal.png").convert("RGB"), dtype=np.uint8)
    rgh_raw = np.asarray(Image.open(tex_dir / "bark_roughness.png").convert("L"), dtype=np.uint8)
    hgt_512 = np.asarray(Image.open(tex_dir / "bark_height.png").convert("L"), dtype=np.float64)

    if alb_512.shape[:2] != (512, 512):
        alb_512 = np.asarray(Image.fromarray(alb_512).resize((512, 512), Image.Resampling.LANCZOS), dtype=np.uint8)
    if nrm_raw.shape[:2] != (512, 512):
        nrm_raw = np.asarray(Image.fromarray(nrm_raw).resize((512, 512), Image.Resampling.LANCZOS), dtype=np.uint8)
    if rgh_raw.shape[:2] != (512, 512):
        rgh_raw = np.asarray(Image.fromarray(rgh_raw).resize((512, 512), Image.Resampling.LANCZOS), dtype=np.uint8)
    if hgt_512.shape[:2] != (512, 512):
        hgt_512 = np.asarray(Image.fromarray(hgt_512.astype(np.uint8)).resize((512, 512), Image.Resampling.LANCZOS), dtype=np.float64)

    # Verify raw normal orientation against bark_height gradient; flip R when inverted.
    grad_row, grad_col = np.gradient(hgt_512)
    raw_nx = nrm_raw[..., 0].astype(np.float64) - 128.0
    need_flip_r = float(np.corrcoef(raw_nx.ravel(), (-grad_col).ravel())[0, 1]) < 0.0
    nrm_512 = flip_normal_r_and_renormalize(nrm_raw, flip_r=need_flip_r, z_floor=0.45)

    # Confirm post-fix OpenGL handedness (+X right -> corr(nx, -dh/dx) > 0, +Y up -> corr(ny, +dh/drow) > 0)
    cx = float(np.corrcoef((nrm_512[..., 0].astype(np.float64) - 128.0).ravel(), (-grad_col).ravel())[0, 1])
    cy = float(np.corrcoef((nrm_512[..., 1].astype(np.float64) - 128.0).ravel(), (+grad_row).ravel())[0, 1])
    if cx <= 0.0 or cy <= 0.0:
        raise RuntimeError(f"{species} bark normal failed OpenGL handedness check: cx={cx:+.3f}, cy={cy:+.3f}")

    # Confirm bark colorimetry for species without FOREST_BARK override
    if species in UNGRADED_BARK_SPECIES:
        lin_mean = linear_from_srgb(alb_512).mean(axis=(0, 1))
        luma = 0.2126 * lin_mean[0] + 0.7152 * lin_mean[1] + 0.0722 * lin_mean[2]
        if not (lin_mean[0] <= 2.0 * lin_mean[2] and lin_mean[0] >= 0.95 * lin_mean[2] and 0.05 < luma < 0.65):
            raise RuntimeError(f"{species} bark colorimetry out of range: mean={lin_mean.tolist()}, luma={luma:.3f}")

    r_lo, r_hi = BARK_ROUGHNESS_RANGE[species]
    rgh_512 = calibrate_bark_roughness(rgh_raw, r_lo, r_hi)

    opaque = np.full((512, 512, 1), 255, dtype=np.uint8)
    alb_rgba = np.concatenate([alb_512, opaque], axis=-1)
    nrm_rgba = np.concatenate([nrm_512, opaque], axis=-1)
    rgh_rgba = np.dstack([rgh_512, rgh_512, rgh_512, opaque[..., 0]])

    # Stack 512x512 seamless square tile twice vertically -> 512x1024 matching pack 1:2 bark UVs.
    return {
        "albedo": encode_png(np.concatenate([alb_rgba, alb_rgba], axis=0)),
        "normal": encode_png(np.concatenate([nrm_rgba, nrm_rgba], axis=0)),
        "roughness": encode_png(np.concatenate([rgh_rgba, rgh_rgba], axis=0)),
        "_diag": {
            "flipR": need_flip_r,
            "corrX": round(cx, 3),
            "corrY": round(cy, 3),
            "roughMean": round(float(rgh_512.mean()) / 255.0, 3),
        },
    }


def decode_full_v_palm_foliage(
    masters_dir: Path,
    fm_root: Path,
    size: int = 512,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """Decode coconut palm foliage from its 2K NB3 master sheet with full-V framing (no >6.0 shrink).

    Waterworld's subtropical 3D coconut palm leaflet quad already has physical 17.5:1 aspect
    (0.707 m x 0.040 m), identical to royal_palm (0.630 m x 0.037 m), so the leaflet must span
    full V=[0..1] just like royal_palm rather than shrinking vertically by 0.44x.
    """
    sheet_path = masters_dir / "palm" / "foliage" / "foliage_nb3_2x2.png"
    raw_src = fm_root / "assets" / "materials" / "ai_source" / "palm_leaf_cutout_raw.jpg"
    if not sheet_path.is_file() or not raw_src.is_file():
        raise FileNotFoundError(f"Missing palm NB3 master ({sheet_path}) or ai_source ({raw_src})")

    sheet_img = Image.open(sheet_path).convert("RGB")
    q_albedo, q_normal, q_depth, q_rough = split_grid_sheet(sheet_img, cols=2, rows=2)

    src_rgb = np.asarray(Image.open(raw_src).convert("RGB"), dtype=np.uint8)
    alpha_hi, _ = _bot._segment_black_bg_leaf(src_rgb)
    h_hi, w_hi = src_rgb.shape[:2]
    fg_mask = alpha_hi > 64
    ys, xs = np.nonzero(fg_mask)
    x0, x1 = int(xs.min()), int(xs.max())
    y0, y1 = int(ys.min()), int(ys.max())
    base_span = max(8, int((x1 - x0) * 0.06))
    base_ys, _ = np.nonzero(fg_mask[:, x0 : x0 + base_span])
    y_attach = float(np.median(base_ys)) if len(base_ys) > 0 else 0.5 * (y0 + y1)
    # Full-V framing: tight around the leaflet blade without the >6.0 shrink factor.
    half_h = max(abs(y_attach - y0), abs(y1 - y_attach)) * 1.04
    pad_x = float(x1 - x0) * 0.025
    box_norm = (
        (x0 - pad_x) / w_hi,
        (y_attach - half_h) / h_hi,
        (x1 + pad_x) / w_hi,
        (y_attach + half_h) / h_hi,
    )

    alpha = np.asarray(_bot._crop_and_resize(Image.fromarray(alpha_hi, mode="L"), box_norm, size, 0), dtype=np.uint8)
    alb_rgb = np.asarray(_bot._crop_and_resize(q_albedo, box_norm, size, (0, 0, 0)), dtype=np.uint8)

    nrm_q = np.asarray(q_normal, dtype=np.uint8)
    a_q = np.asarray(Image.fromarray(alpha_hi, mode="L").resize(q_normal.size, Image.Resampling.BILINEAR), dtype=np.uint8)
    valid_n = (a_q >= 180) & (nrm_q[..., 2] >= 120)
    if valid_n.any() and not valid_n.all():
        _, idx = distance_transform_edt(~valid_n, return_indices=True)
        nrm_q = np.where(valid_n[:, :, None], nrm_q, nrm_q[idx[0], idx[1]])
    nrm_raw = np.asarray(_bot._crop_and_resize(Image.fromarray(nrm_q, mode="RGB"), box_norm, size, (128, 128, 255)), dtype=np.uint8)
    dep_raw = np.asarray(_bot._crop_and_resize(q_depth.convert("L"), box_norm, size, 0), dtype=np.uint8)
    rgh_raw = np.asarray(_bot._crop_and_resize(q_rough.convert("L"), box_norm, size, 160), dtype=np.uint8)

    a_f = alpha.astype(np.float32) / 255.0
    rim = (a_f > 0.06) & (a_f < 0.92)
    if rim.any():
        unp = np.clip(alb_rgb.astype(np.float32) / np.maximum(a_f[:, :, None], 0.35), 0.0, 255.0).astype(np.uint8)
        alb_rgb = np.where(rim[:, :, None], unp, alb_rgb)
    albedo_rgba = bleed_rgba_cutout(np.dstack([alb_rgb, alpha]), alpha_threshold=96)

    # Decode directly as true OpenGL tangent-space normal (invert_r=False).
    normal_rgb = convert_camera_normal_to_opengl(nrm_raw, invert_r=False, xy_scale=0.65, z_floor=0.70)
    fg = alpha >= 16
    normal_rgb = np.where(fg[:, :, None], normal_rgb, np.array([128, 128, 255], dtype=np.uint8)[None, None, :])
    thickness = clean_depth_map(dep_raw, alpha_mask=alpha, erode_px=1)
    rough = np.where(fg, np.clip(rgh_raw, 40, 235).astype(np.uint8), np.uint8(160))
    return albedo_rgba, normal_rgb, rough, thickness


def tufted_spray_pbr(
    tuft_albedo_rgba: np.ndarray,
    tuft_normal_rgb: np.ndarray,
    tuft_rough_u8: np.ndarray,
    size: int = 256,
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Composite a tamarack/larch 7-tuft shoot spray with true OpenGL CCW normal rotation and roughness."""
    tuft_albedo = Image.fromarray(tuft_albedo_rgba, mode="RGBA")
    n = tuft_albedo.width
    alpha = tuft_albedo_rgba[..., 3]
    opaque = np.argwhere(alpha > 128)
    base = (int(opaque[:, 1].min()) + 2, int(np.median(opaque[opaque[:, 1] < opaque[:, 1].min() + n // 16][:, 0])))
    spur = tuft_albedo_rgba[..., :3][alpha > 128][(opaque[:, 1] < base[0] + n // 14)].mean(axis=0)

    big = 2 * size
    albedo = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    normal = Image.new("RGBA", (big, big), (128, 128, 255, 255))
    rough = Image.new("RGBA", (big, big), (180, 180, 180, 255))

    # Central woody twig with cylindrical OpenGL vertical normal gradient and rough woody finish.
    y0, y1 = big // 2 - big // 90, big // 2 + big // 90
    twig = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    ImageDraw.Draw(twig).rectangle([0, y0, big, y1], fill=(*[int(c) for c in spur], 255))
    albedo.alpha_composite(twig)

    twig_nrm_arr = np.zeros((big, big, 4), dtype=np.uint8)
    twig_rgh_arr = np.zeros((big, big, 4), dtype=np.uint8)
    for y in range(max(0, y0), min(big, y1 + 1)):
        # Top of horizontal twig faces +Y up (ny > 0), bottom faces -Y down (ny < 0)
        frac = (y - 0.5 * (y0 + y1)) / max(0.5 * (y1 - y0), 1.0)
        ny = float(np.clip(-frac * 0.65, -0.7, 0.7))
        nz = float(np.sqrt(max(1.0 - ny * ny, 0.25)))
        twig_nrm_arr[y, :, 0] = 128
        twig_nrm_arr[y, :, 1] = int(round((ny * 0.5 + 0.5) * 255.0))
        twig_nrm_arr[y, :, 2] = int(round((nz * 0.5 + 0.5) * 255.0))
        twig_nrm_arr[y, :, 3] = 255
        twig_rgh_arr[y, :, :3] = 220  # matte woody twig (~0.86)
        twig_rgh_arr[y, :, 3] = 255
    normal.alpha_composite(Image.fromarray(twig_nrm_arr, mode="RGBA"))
    rough.alpha_composite(Image.fromarray(twig_rgh_arr, mode="RGBA"))

    tuft_nrm_f = tuft_normal_rgb[..., :3].astype(np.float64) / 127.5 - 1.0
    tuft_rgh_rgba = np.dstack([tuft_rough_u8, tuft_rough_u8, tuft_rough_u8, alpha])
    pad_rough = Image.new("RGBA", (2 * n, 2 * n), (180, 180, 180, 0))
    pad_rough.paste(Image.fromarray(tuft_rgh_rgba, mode="RGBA"), (n - base[0], n - base[1]))

    tufts = [(0.08 + 0.12 * k, (40.0 + 12.0 * (k % 3)) * (1 if k % 2 else -1)) for k in range(6)] + [(0.78, 0.0)]
    for u, angle in tufts:
        scale = 0.5 * big / (n - base[0])
        pad = Image.new("RGBA", (2 * n, 2 * n), (0, 0, 0, 0))
        pad.paste(tuft_albedo, (n - base[0], n - base[1]))

        # PIL.Image.rotate(+angle) is CCW; OpenGL (+X right, +Y up) CCW rotation:
        #   nx' =  c*nx - s*ny
        #   ny' =  s*nx + c*ny
        c, s = np.cos(np.radians(angle)), np.sin(np.radians(angle))
        nx, ny, nz = tuft_nrm_f[..., 0], tuft_nrm_f[..., 1], tuft_nrm_f[..., 2]
        turned = np.empty((n, n, 4), dtype=np.uint8)
        turned[..., 0] = np.clip(np.round((c * nx - s * ny + 1.0) * 127.5), 0, 255).astype(np.uint8)
        turned[..., 1] = np.clip(np.round((s * nx + c * ny + 1.0) * 127.5), 0, 255).astype(np.uint8)
        turned[..., 2] = np.clip(np.round((nz + 1.0) * 127.5), 128, 255).astype(np.uint8)
        turned[..., 3] = alpha
        pad_normal = Image.new("RGBA", (2 * n, 2 * n), (128, 128, 255, 0))
        pad_normal.paste(Image.fromarray(turned, mode="RGBA"), (n - base[0], n - base[1]))

        side = max(2, int(2 * n * scale))
        at = (int(u * big) - side // 2, big // 2 - side // 2)
        for layer, target in ((pad, albedo), (pad_normal, normal), (pad_rough, rough)):
            placed = layer.rotate(angle, resample=Image.Resampling.BICUBIC, center=(n, n)).resize((side, side), Image.Resampling.LANCZOS)
            sheet = Image.new("RGBA", (big, big), (0, 0, 0, 0))
            sheet.paste(placed, at)
            target.alpha_composite(sheet)

    # Clean 2x downsample with edge-bleed on albedo and renormalization on normals
    alb_arr = np.asarray(albedo, dtype=np.uint8)
    alb_bled = bleed_rgba_cutout(alb_arr, alpha_threshold=96)
    alb_rgb_256 = np.asarray(Image.fromarray(alb_bled[..., :3], mode="RGB").resize((size, size), Image.Resampling.LANCZOS), dtype=np.uint8)
    alb_a_256 = np.asarray(Image.fromarray(alb_arr[..., 3], mode="L").resize((size, size), Image.Resampling.LANCZOS), dtype=np.uint8)
    final_albedo = bleed_rgba_cutout(np.dstack([alb_rgb_256, alb_a_256]), alpha_threshold=96)

    nrm_256 = np.asarray(normal.convert("RGB").resize((size, size), Image.Resampling.LANCZOS), dtype=np.uint8)
    nrm_256 = flip_normal_r_and_renormalize(nrm_256, flip_r=False, z_floor=0.45)
    fg = alb_a_256 >= 16
    nrm_256 = np.where(fg[:, :, None], nrm_256, np.array([128, 128, 255], dtype=np.uint8)[None, None, :])

    rgh_256 = np.asarray(rough.convert("L").resize((size, size), Image.Resampling.LANCZOS), dtype=np.uint8)
    if fg.any() and not fg.all():
        _, idx = distance_transform_edt(~fg, return_indices=True)
        rgh_256 = np.where(fg, rgh_256, rgh_256[idx[0], idx[1]])
    rgh_256 = np.clip(rgh_256, 100, 242).astype(np.uint8)
    return final_albedo, nrm_256, rgh_256


def downsample_leaf_256(
    albedo_rgba: np.ndarray,
    normal_rgb: np.ndarray,
    rough_u8: np.ndarray,
    size: int = 256,
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Cleanly downsample 512px leaf maps to 256px without premultiplied dark borders or flat rim normals."""
    alb_bled = bleed_rgba_cutout(albedo_rgba, alpha_threshold=96)
    rgb_256 = np.asarray(Image.fromarray(alb_bled[..., :3], mode="RGB").resize((size, size), Image.Resampling.LANCZOS), dtype=np.uint8)
    a_256 = np.asarray(Image.fromarray(albedo_rgba[..., 3], mode="L").resize((size, size), Image.Resampling.LANCZOS), dtype=np.uint8)
    out_albedo = bleed_rgba_cutout(np.dstack([rgb_256, a_256]), alpha_threshold=96)

    fg_hi = albedo_rgba[..., 3] >= 128
    nrm_hi = normal_rgb[..., :3].copy()
    if fg_hi.any() and not fg_hi.all():
        _, idx = distance_transform_edt(~fg_hi, return_indices=True)
        nrm_hi = np.where(fg_hi[:, :, None], nrm_hi, nrm_hi[idx[0], idx[1]])
    nrm_256 = np.asarray(Image.fromarray(nrm_hi, mode="RGB").resize((size, size), Image.Resampling.LANCZOS), dtype=np.uint8)
    nrm_256 = flip_normal_r_and_renormalize(nrm_256, flip_r=False, z_floor=0.50)
    fg_lo = a_256 >= 16
    nrm_256 = np.where(fg_lo[:, :, None], nrm_256, np.array([128, 128, 255], dtype=np.uint8)[None, None, :])

    rgh_256 = np.asarray(Image.fromarray(rough_u8, mode="L").resize((size, size), Image.Resampling.LANCZOS), dtype=np.uint8)
    if fg_lo.any() and not fg_lo.all():
        _, idx = distance_transform_edt(~fg_lo, return_indices=True)
        rgh_256 = np.where(fg_lo, rgh_256, rgh_256[idx[0], idx[1]])
    rgh_256 = np.clip(rgh_256, 100, 242).astype(np.uint8)
    return out_albedo, nrm_256, rgh_256


def build_foliage_variants_256(
    tex_dir: Path,
    species: str,
    *,
    masters_dir: Path,
    fm_root: Path,
) -> dict[str, bytes]:
    """Build canonical 256x256 RGBA foliage_{0,1,2} albedo & normal (RGB=OpenGL normal, A=roughness+thickness)."""
    if species == "palm":
        alb_512, nrm_512, rgh_raw, thk_512 = decode_full_v_palm_foliage(masters_dir, fm_root, size=512)
        need_flip_r = False
    else:
        alb_512 = np.asarray(Image.open(tex_dir / "foliage_albedo.png").convert("RGBA"), dtype=np.uint8)
        nrm_raw = np.asarray(Image.open(tex_dir / "foliage_normal.png").convert("RGB"), dtype=np.uint8)
        rgh_raw = np.asarray(Image.open(tex_dir / "foliage_roughness.png").convert("L"), dtype=np.uint8)
        thk_512 = np.asarray(Image.open(tex_dir / "foliage_thickness.png").convert("L"), dtype=np.uint8)

        # Verify OpenGL rim normal X orientation against smoothed alpha gradient; flip R when inverted.
        a_sm = gaussian_filter(alb_512[..., 3].astype(np.float64), sigma=2.0)
        _, da_dc = np.gradient(a_sm)
        rim = (a_sm > 20.0) & (a_sm < 235.0)
        raw_cx = float(np.corrcoef((nrm_raw[..., 0].astype(np.float64) - 128.0)[rim], (-da_dc)[rim])[0, 1])
        need_flip_r = raw_cx < 0.0
        nrm_512 = flip_normal_r_and_renormalize(nrm_raw, flip_r=need_flip_r, z_floor=0.50)

    # Confirm post-fix rim OpenGL handedness (+X right, +Y up)
    a_sm = gaussian_filter(alb_512[..., 3].astype(np.float64), sigma=2.0)
    da_dr, da_dc = np.gradient(a_sm)
    rim = (a_sm > 20.0) & (a_sm < 235.0)
    cx = float(np.corrcoef((nrm_512[..., 0].astype(np.float64) - 128.0)[rim], (-da_dc)[rim])[0, 1])
    cy = float(np.corrcoef((nrm_512[..., 1].astype(np.float64) - 128.0)[rim], (+da_dr)[rim])[0, 1])
    if cx <= 0.0 or cy <= 0.0:
        raise RuntimeError(f"{species} leaf normal failed OpenGL rim handedness check: cx={cx:+.3f}, cy={cy:+.3f}")

    r_lo, r_hi = LEAF_ROUGHNESS_RANGE[species]
    rgh_512 = calibrate_leaf_roughness(rgh_raw, thk_512, alb_512[..., 3], r_lo, r_hi)

    if species == "larch":
        base_alb, base_nrm, base_rgh = tufted_spray_pbr(alb_512, nrm_512, rgh_512, size=256)
    else:
        base_alb, base_nrm, base_rgh = downsample_leaf_256(alb_512, nrm_512, rgh_512, size=256)

    out: dict[str, bytes] = {}
    if species in UNIFORM_CONIFERS:
        alb_bytes = encode_png(base_alb)
        nrm_bytes = encode_png(np.dstack([base_nrm, base_rgh]))
        for i in range(3):
            out[f"foliage_{i}_albedo"] = alb_bytes
            out[f"foliage_{i}_normal"] = nrm_bytes
    else:
        alpha = base_alb[..., 3]
        for i, (rgb_mul, rgh_mul) in enumerate(LEAF_VARIANTS):
            if i == 0:
                v_alb = base_alb
                v_rgh = base_rgh
            else:
                scaled_rgb = np.clip(
                    np.round(base_alb[..., :3].astype(np.float32) * np.array(rgb_mul, dtype=np.float32)[None, None, :]),
                    0, 255,
                ).astype(np.uint8)
                v_alb = bleed_rgba_cutout(np.dstack([scaled_rgb, alpha]), alpha_threshold=96)
                v_rgh = np.clip(np.round(base_rgh.astype(np.float32) * rgh_mul), 100, 242).astype(np.uint8)
            out[f"foliage_{i}_albedo"] = encode_png(v_alb)
            out[f"foliage_{i}_normal"] = encode_png(np.dstack([base_nrm, v_rgh]))

    out["_diag"] = {
        "flipR": need_flip_r,
        "rimX": round(cx, 3),
        "rimY": round(cy, 3),
        "coverage": round(float((base_alb[..., 3] > 127).mean()), 3),
        "roughMean": round(float(base_rgh[base_alb[..., 3] > 127].mean()) / 255.0, 3),
    }
    return out


def update_pack(
    pack_name: str,
    barks: dict[str, dict[str, bytes]],
    foliages: dict[str, dict[str, bytes]],
    *,
    dry_run: bool = False,
) -> dict:
    pack_dir = WATERWORLD_ROOT / "assets" / "forest-scenery" / pack_name
    manifest_path = pack_dir / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    files_written: dict[str, tuple[bytes, int, int]] = {}

    for proto in manifest["prototypes"]:
        sp = proto["species"]
        if sp not in barks or sp not in foliages:
            raise KeyError(f"{pack_name}: unexpected species {sp}")
        for mat in proto["nativeMaterials"]:
            name = mat["name"]
            if name == "bark":
                slot_map = (("albedo", "albedo", 512, 1024), ("normal", "normal", 512, 1024), ("roughnessMap", "roughness", 512, 1024))
                src = barks[sp]
            elif name.startswith("foliage_"):
                idx = int(name.split("_")[-1])
                slot_map = (("albedo", f"foliage_{idx}_albedo", 256, 256), ("normal", f"foliage_{idx}_normal", 256, 256))
                src = foliages[sp]
            else:
                continue

            for slot, key, exp_w, exp_h in slot_map:
                entry = mat.get(slot)
                if not entry:
                    continue
                fname = entry["file"]
                raw = src[key]
                if fname in files_written and files_written[fname][0] != raw:
                    raise RuntimeError(f"{pack_name}: conflicting bytes for shared filename {fname}")
                files_written[fname] = (raw, exp_w, exp_h)
                entry["bytes"] = len(raw)
                entry["sha256"] = sha256_hex(raw)
                if "width" in entry:
                    entry["width"] = exp_w
                if "height" in entry:
                    entry["height"] = exp_h
                if fname in manifest.get("files", {}):
                    manifest["files"][fname]["bytes"] = len(raw)
                    manifest["files"][fname]["sha256"] = entry["sha256"]

    if not dry_run:
        for fname, (raw, _, _) in sorted(files_written.items()):
            (pack_dir / fname).write_bytes(raw)
        manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")

    return {
        "pack": pack_name,
        "updatedPngs": len(files_written),
        "totalBytes": sum(len(raw) for raw, _, _ in files_written.values()),
    }


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--forestmodeler", type=Path, default=DEFAULT_FM_ROOT)
    ap.add_argument("--masters", type=Path, default=DEFAULT_MASTERS_DIR)
    ap.add_argument("--packs", nargs="+", default=["saba", "portugal", "northern", "subtropical"],
                    choices=["saba", "portugal", "northern", "subtropical"])
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args(argv)

    fm_tex = args.forestmodeler / "assets" / "materials" / "textures"
    barks: dict[str, dict[str, bytes]] = {}
    foliages: dict[str, dict[str, bytes]] = {}

    for sp in ALL_SPECIES:
        sp_dir = fm_tex / sp
        barks[sp] = build_bark_512x1024(sp_dir, sp)
        foliages[sp] = build_foliage_variants_256(sp_dir, sp, masters_dir=args.masters, fm_root=args.forestmodeler)
        bd, fd = barks[sp]["_diag"], foliages[sp]["_diag"]
        print(
            f"[{sp:10s}] bark: flipR={str(bd['flipR']):5s} corr=({bd['corrX']:+.2f},{bd['corrY']:+.2f}) rgh={bd['roughMean']:.2f} | "
            f"leaf: flipR={str(fd['flipR']):5s} rim=({fd['rimX']:+.2f},{fd['rimY']:+.2f}) cov={fd['coverage']:.3f} rgh={fd['roughMean']:.2f}",
            flush=True,
        )

    for pack in args.packs:
        res = update_pack(pack, barks, foliages, dry_run=args.dry_run)
        print(f"pack {res['pack']:12s}: {res['updatedPngs']:2d} PNGs ({res['totalBytes'] / 1048576:.2f} MiB){' [dry-run]' if args.dry_run else ''}", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
