#!/usr/bin/env python3
# Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
"""2K lossless Gemini Nano Banana 3 PBR synthesizer for Waterworld cold-weather wardrobe garments.

Runs a 2-stage cached offline photogrammetry pipeline via `scripts/nano_banana_pbr.py`
(`gemini-nano-banana-3`, lossless 2K PNG, `thinking_level="high"`) for all six authentic 1550s
cold-weather garment fabrics & trims used by `scripts/prepare-wardrobe.mjs`:

  1. `wool_broadcloth`   - Heavy 1550 Iberian fulled broadcloth wool twill (cloak outer)
  2. `linen_lining`      - Hand-loomed 1550 coarse unbleached flax linen (cloak inner lining)
  3. `cloak_collar_trim` - Tailored dark 1550 velvet/worsted facing + woven edge braid (horizontal strip)
  4. `deerskin_hide`     - Brain-tanned smoked northern woodland deerskin/moosehide (Algonquian robe outer)
  5. `algonquian_band`   - Authentic mineral-ochre/vermilion/charcoal/bone painted geometric band (horizontal strip)
  6. `woodland_fur`      - Thick northern woodland beaver/otter/fox pelt fur combed vertically downward

Stage A generates a flat-lit, shadowless, straight-down orthographic 2K photoreal reference.
Stage B pre-tiles Stage A into an exact 2x2 grid `[src | src] / [src | src]` and extracts
pixel-locked 1024x1024 de-lit Albedo, OpenGL tangent-space Normal (`+X` right, `+Y` up, `+Z` out),
Relative Height, Roughness, Cavity AO, and Specular maps in ONE `gemini-nano-banana-3` call.

All full-resolution 1024x1024 PBR masters are written under `<cache_dir>/wardrobe-masters/<material>/`
(defaulting to `/Users/alexwall/dev/waterworld/.cache/nano-banana-3` when present, else repo `.cache/`).

Usage:
  python3 scripts/nano-banana-wardrobe-pbr.py --dry-run
  python3 scripts/nano-banana-wardrobe-pbr.py --workers 3
  python3 scripts/nano-banana-wardrobe-pbr.py --only wool_broadcloth,woodland_fur
"""
from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
import json
import math
import os
from pathlib import Path
import sys
import time

import numpy as np
from PIL import Image, ImageFilter

SCRIPTS_DIR = Path(__file__).resolve().parent
WATERWORLD_ROOT = SCRIPTS_DIR.parent
MAIN_REPO_ROOT = Path("/Users/alexwall/dev/waterworld")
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


def default_shared_cache_dir() -> Path:
    shared = MAIN_REPO_ROOT / ".cache" / "nano-banana-3"
    if shared.parent.is_dir():
        return shared
    return DEFAULT_CACHE_DIR


def load_env_api_key_if_missing() -> None:
    """Populate GEMINI_API_KEY in-process from local or main-repo .env.local without ever logging it."""
    if os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_API_KEY"):
        return
    candidates = (
        WATERWORLD_ROOT / ".env.local",
        MAIN_REPO_ROOT / ".env.local",
        WATERWORLD_ROOT / ".env",
        MAIN_REPO_ROOT / ".env",
    )
    for env_file in candidates:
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


# Historical 1550s wardrobe material specifications.
# Neutral mid-value chroma on wool_broadcloth and deerskin_hide ensures per-person actor tinting
# (`picture / regionMedian` in js/wgsl/crew-continuum.js) preserves crisp weave/grain relief cleanly.
MATERIAL_SPECS: dict[str, dict] = {
    "wool_broadcloth": {
        "desc": "heavy 1550 Iberian fulled broadcloth wool twill fabric with diagonal weave, spun yarn slubs, and soft wool nap",
        "stage_a_prompt": (
            "Flat-lit, shadowless, overcast straight-down orthographic seamless tileable photorealistic PBR textile "
            "albedo texture filling the entire square frame (zero perspective, zero drape folds, zero vignette, zero border). "
            "Macro top-down view (representing an 18 cm x 18 cm swatch) of authentic heavy 16th-century Iberian hand-loomed "
            "fulled broadcloth wool twill (paño / burel) in a balanced neutral warm stone-taupe heathered wool tone "
            "(medium-grey warm undyed wool, even luminance across the frame so it can be dyed cleanly). Clear tight 2/2 "
            "diagonal twill rib lines running at 45 degrees, organic hand-spun wool yarn thickness variations, fine soft "
            "felted wool surface fuzz, and crisp dark micro-interstices between threads. Strictly seamless across all four edges."
        ),
        "horizontal_only": False,
        "phase_lock": True,
        "phase_overlap": 0.04,
        "phase_min_frac": 0.85,
        "border_blend": 0.09,
        "delight_strength": 0.28,
        "normal_xy_scale": 1.15,
        "ao_floor": 0.45,
        "rough_range": (0.76, 0.96),
    },
    "linen_lining": {
        "desc": "1550 hand-loomed coarse unbleached flax linen plain-weave cloak lining with natural slub yarns",
        "stage_a_prompt": (
            "Flat-lit, shadowless, overcast straight-down orthographic seamless tileable photorealistic PBR textile "
            "albedo texture filling the entire square frame (zero perspective, zero folds, zero vignette, zero border). "
            "Macro top-down view (representing a 14 cm x 14 cm swatch) of authentic 16th-century hand-woven coarse "
            "unbleached European flax linen (lienzo) used to line winter cloaks: warm natural oatmeal-ecru cream-tan "
            "linen threads in a crisp balanced plain weave (horizontal weft interlaced over vertical warp), visible "
            "organic flax yarn slubs, tiny natural darker flax-husk flecks, and fine shadowed weave pores between yarns. "
            "Strictly seamless across all four edges."
        ),
        "horizontal_only": False,
        "phase_lock": True,
        "phase_overlap": 0.04,
        "phase_min_frac": 0.85,
        "border_blend": 0.09,
        "delight_strength": 0.25,
        "normal_xy_scale": 1.10,
        "ao_floor": 0.50,
        "rough_range": (0.72, 0.94),
    },
    "cloak_collar_trim": {
        "desc": "1550 Iberian dark woven wool-velvet cloak collar facing with horizontal hand-stitched braided cord border",
        "stage_a_prompt": (
            "Flat-lit, shadowless, overcast straight-down orthographic photorealistic PBR textile trim band filling the "
            "entire square frame (zero perspective, zero folds, zero vignette, zero outer frame). Strictly horizontal "
            "tailored 1550 Iberian cloak collar facing strip oriented left-to-right: upper 72% is dense dark charcoal-espresso "
            "fulled wool-velvet broadcloth facing with fine woven twill texture and subtle matte nap; lower 28% is an "
            "authentic hand-sewn horizontal woven passementerie braided wool-and-antique-bronze decorative cord trim with "
            "crisp diagonal braid plaiting, recessed channel piping, and neat hand-stitched waxed-thread running stitches "
            "anchoring the braid to the collar facing. Pattern repeats seamlessly left-to-right across the horizontal edges."
        ),
        "horizontal_only": True,
        "phase_lock": True,
        "phase_match_y": (0.70, 0.99),
        "phase_overlap": 0.05,
        "phase_min_frac": 0.68,
        "border_blend": 0.10,
        "delight_strength": 0.14,
        "normal_xy_scale": 1.15,
        "ao_floor": 0.42,
        "rough_range": (0.64, 0.92),
    },
    "deerskin_hide": {
        "desc": "16th-century brain-tanned smoked northern woodland deerskin buckskin suede hide with supple fibrous grain",
        "stage_a_prompt": (
            "Flat-lit, shadowless, overcast straight-down orthographic seamless tileable photorealistic PBR leather "
            "albedo texture filling the entire square frame (zero perspective, zero folds, zero vignette, zero border). "
            "Macro top-down view (representing a 30 cm x 30 cm swatch) of authentic 16th-century northeastern Algonquian "
            "brain-tanned, wood-smoked deerskin and moosehide buckskin used for winter robes: warm golden-tan smoked "
            "buckskin tone with soft matte velvety suede nap, delicate natural leather grain pores, subtle organic "
            "smoke-tanning tonal warmth variation, and fine supple hand-worked fiber texture (NO glossy cowhide shine, "
            "NO artificial grid lines, NO dark patches). Strictly seamless across all four edges."
        ),
        "horizontal_only": False,
        "border_blend": 0.10,
        "delight_strength": 0.25,
        "normal_xy_scale": 1.00,
        "ao_floor": 0.56,
        "rough_range": (0.74, 0.95),
    },
    "algonquian_band": {
        "desc": "authentic 16th-century northeastern Algonquian mineral-ochre vermilion charcoal and bone-cream painted geometric band on tanned deerskin",
        "stage_a_prompt": (
            "Flat-lit, shadowless, overcast straight-down orthographic photorealistic PBR painted-hide trim strip filling "
            "the entire square frame (zero perspective, zero folds, zero vignette, zero white margin). Strictly horizontal "
            "16th-century northeastern Algonquian hand-painted mineral-pigment geometric border band painted directly onto "
            "warm smoked tanned deerskin buckskin, running left-to-right across the full width: top and bottom double "
            "framing stripes in deep pine-soot charcoal black and natural bone-cream kaolin clay pigment, enclosing a "
            "rich repeating horizontal frieze of four bold hand-painted geometric chevrons, stepped triangles, and nested "
            "diamond motifs in authentic earthy iron-oxide red ochre, muted cinnabar vermilion, charcoal black, and warm "
            "bone-cream on exposed buckskin suede. Natural hand-brushed mineral pigment texture visibly absorbed into the "
            "soft deerskin grain with subtle authentic wear. Strictly seamless left-to-right across the horizontal edges."
        ),
        "horizontal_only": True,
        "phase_lock": True,
        "phase_match_y": (0.10, 0.90),
        "phase_overlap": 0.04,
        "phase_min_frac": 0.68,
        "border_blend": 0.08,
        "delight_strength": 0.12,
        "normal_xy_scale": 0.95,
        "ao_floor": 0.52,
        "rough_range": (0.76, 0.96),
    },
    "woodland_fur": {
        "desc": "thick lush northern woodland beaver otter and dark winter fox pelt fur with vertical downward combed guard hairs",
        "stage_a_prompt": (
            "Flat-lit, shadowless, overcast straight-down orthographic seamless tileable photorealistic PBR animal fur "
            "albedo texture filling the entire square frame (zero perspective, zero skin bald spots, zero vignette, zero border). "
            "Macro top-down view (representing a 22 cm x 22 cm pelt swatch) of thick lush northern woodland beaver, river "
            "otter, and dark winter fox winter-robe fur pelt with every single hair combed strictly vertically top-to-bottom: "
            "dense dark chocolate-umber underfur layered beneath thousands of fine silky overlapping chestnut-brown and "
            "deep walnut guard hairs with natural warm pale-tawny and frosted-cinnamon hair tips catching subtle fiber "
            "separation. Rich organic layered lock tufts and deep fur cavities between strands, zero directional sunlight "
            "shadow cast across the frame. Strictly seamless across all four edges."
        ),
        "horizontal_only": False,
        "border_blend": 0.10,
        "delight_strength": 0.22,
        "normal_xy_scale": 1.25,
        "ao_floor": 0.34,
        "rough_range": (0.58, 0.92),
    },
}


def build_wardrobe_pbr_prompt(material_desc: str, *, horizontal_only: bool = False) -> str:
    wrap_clause = (
        "Ensure horizontal left-to-right pattern continuity while keeping top-to-bottom band alignment strictly intact."
        if horizontal_only
        else "Ensure the top-down fabric/hide/fur pattern wraps seamlessly across all four tile borders with uniform scale."
    )
    return (
        f"The input image is ALREADY a pre-tiled 2x2 grid containing four identical copies of the same {material_desc}. "
        f"Transform EACH quadrant STRICTLY IN PLACE at exact 1:1 pixel coordinates (DO NOT zoom, DO NOT crop, DO NOT shift, "
        f"DO NOT rescale, ZERO borders, ZERO dividing lines, ZERO text labels). Every single thread, twill rib, stitch, "
        f"painted motif, hide pore, and fur hair MUST stay at the EXACT same (x, y) pixel location inside its quadrant as in the input image:\n"
        f"- TOP-LEFT quadrant: De-lit flat-lit BaseColor ALBEDO (remove directional sunlight, cast shadows, and glossy glare; keep exact textile/hide/fur colors, pigments, stitches, and fibers in place).\n"
        f"- TOP-RIGHT quadrant: Camera-space SURFACE NORMAL map (+X right: R=(1-nx)/2, +Y up: G=(1+ny)/2, +Z toward camera: B=(1+nz)/2; flat surface is #8080FF) showing crisp micro-weave threads, braid plaiting, hide grain, or fur hair direction aligned 1:1 to the input quadrant.\n"
        f"- BOTTOM-LEFT quadrant: Grayscale relative DEPTH / HEIGHT map (white #FFFFFF = raised yarn crest, braid ridge, outer guard hair; black #000000 = recessed weave pore, stitch cavity, deep underfur gap) aligned 1:1 to the input quadrant.\n"
        f"- BOTTOM-RIGHT quadrant: Grayscale PBR ROUGHNESS map (white #FFFFFF = ultra-matte felted wool/suede/mineral pigment; mid-gray #909090 = satin guard hair tips/waxed thread/cord braid) aligned 1:1 to the input quadrant.\n"
        f"{wrap_clause}"
    )


def _horizontal_periodic_blur(arr: np.ndarray, radius: float) -> np.ndarray:
    """Periodic wrap in X, edge-clamp in Y Gaussian blur on float32 [0, 1]."""
    pad = max(4, int(math.ceil(radius * 2.5)))
    pad_x = ((0, 0), (pad, pad)) + ((0, 0),) * (arr.ndim - 2)
    pad_y = ((pad, pad), (0, 0)) + ((0, 0),) * (arr.ndim - 2)
    padded = np.pad(np.pad(arr, pad_x, mode="wrap"), pad_y, mode="edge")
    u8 = np.clip(np.round(padded * 255.0), 0, 255).astype(np.uint8)
    mode = "L" if arr.ndim == 2 else "RGB"
    blurred = Image.fromarray(u8, mode=mode).filter(ImageFilter.GaussianBlur(radius=radius))
    out = np.asarray(blurred, dtype=np.float32) / 255.0
    return out[pad:-pad, pad:-pad]


def make_seamless_horizontal(
    img_u8: np.ndarray,
    *,
    size: int | None = None,
    border_blend: float = 0.09,
    delight_strength: float = 0.0,
    is_normal: bool = False,
) -> np.ndarray:
    """Make an (H, W) or (H, W, 3) horizontal trim strip strictly seamless left-to-right without disturbing vertical bands."""
    arr = np.asarray(img_u8)
    pil_mode = "L" if arr.ndim == 2 else "RGB"
    im = Image.fromarray(arr[..., :3] if arr.ndim == 3 else arr, mode=pil_mode)
    if size is not None and im.size != (size, size):
        im = im.resize((size, size), Image.Resampling.LANCZOS)
    f = np.asarray(im, dtype=np.float32) / 255.0
    h, w = f.shape[:2]

    if delight_strength > 0.0 and not is_normal:
        # Remove only horizontal low-frequency illumination drift per row so vertical band contrast stays 100% crisp.
        row_mean = np.mean(f, axis=1, keepdims=True)
        low_x = _horizontal_periodic_blur(f, radius=max(10.0, w * 0.14))
        low_row_mean = np.mean(low_x, axis=1, keepdims=True)
        drift = low_x - low_row_mean
        flattened = np.clip(f - drift, 0.0, 1.0)
        f = f * (1.0 - delight_strength) + flattened * delight_strength

    bx = max(4, int(round(w * float(border_blend))))
    x = np.arange(w, dtype=np.float32)
    dx = np.minimum(x, w - 1 - x)
    wx = 0.5 - 0.5 * np.cos(np.pi * np.clip(dx / float(bx), 0.0, 1.0))
    wx_b = wx[None, :, None] if f.ndim == 3 else wx[None, :]
    rolled = np.roll(f, w // 2, axis=1)
    blended = f * wx_b + rolled * (1.0 - wx_b)

    out = np.clip(np.round(blended * 255.0), 0, 255).astype(np.uint8)
    if is_normal and out.ndim == 3:
        out = convert_camera_normal_to_opengl(out, invert_r=False, invert_g=False, xy_scale=1.0, z_floor=0.22)
    return out


def _find_best_periodic_span(gray: np.ndarray, *, axis: int, overlap_px: int, min_frac: float = 0.72) -> int:
    """Find span L in [min_frac*N, N] where leading overlap matches trailing overlap best (phase-locked tiling)."""
    g = gray if axis == 0 else gray.T
    n = g.shape[0]
    b = max(8, min(int(overlap_px), n // 8))
    lo = max(b * 3, int(round(n * float(min_frac))))
    lead = g[:b] - np.mean(g[:b], axis=0, keepdims=True)

    def score_span(span: int) -> float:
        trail = g[span - b : span]
        trail_hp = trail - np.mean(trail, axis=0, keepdims=True)
        diff = lead - trail_hp
        mse = float(np.mean(diff * diff))
        edge_jump = float(np.mean((g[0] - g[span - 1]) ** 2))
        return mse + 0.35 * edge_jump

    coarse_best = n
    best_score = float("inf")
    for span in range(lo, n + 1, 2):
        s = score_span(span)
        if s < best_score:
            best_score = s
            coarse_best = span
    best_l = coarse_best
    for span in range(max(lo, coarse_best - 4), min(n, coarse_best + 4) + 1):
        s = score_span(span)
        if s < best_score:
            best_score = s
            best_l = span
    return best_l


def _apply_periodic_overlap_1d(arr: np.ndarray, *, axis: int, span: int, overlap_px: int) -> np.ndarray:
    """Fold trailing `overlap_px` into leading `overlap_px` with a raised-cosine blend so wrap edges meet seamlessly."""
    moved = np.swapaxes(arr, 0, 1) if axis == 1 else arr
    b = max(4, min(int(overlap_px), span // 4))
    out_len = span - b
    t = 0.5 - 0.5 * np.cos(np.pi * (np.arange(b, dtype=np.float32) + 0.5) / float(b))
    w = t.reshape((-1,) + (1,) * (moved.ndim - 1))
    out = moved[:out_len].astype(np.float32).copy()
    out[:b] = moved[span - b : span].astype(np.float32) * (1.0 - w) + moved[:b].astype(np.float32) * w
    return np.swapaxes(out, 0, 1) if axis == 1 else out


def _apply_periodic_crop_seamless(
    img_u8: np.ndarray,
    *,
    span_x: int,
    overlap_x: int,
    span_y: int | None,
    overlap_y: int,
    target_size: int,
    delight_strength: float = 0.0,
    horizontal_only: bool = False,
    is_normal: bool = False,
) -> np.ndarray:
    """Apply phase-locked overlap crop (X, and optionally Y), optional de-light, and Lanczos resize to `target_size`."""
    f = np.asarray(img_u8, dtype=np.float32) / 255.0
    if delight_strength > 0.0 and not is_normal:
        if horizontal_only:
            low_x = _horizontal_periodic_blur(f, radius=max(10.0, f.shape[1] * 0.14))
            drift = low_x - np.mean(low_x, axis=1, keepdims=True)
            f = f * (1.0 - delight_strength) + np.clip(f - drift, 0.0, 1.0) * delight_strength
        else:
            pad = max(8, int(min(f.shape[0], f.shape[1]) * 0.12))
            pad_spec = ((pad, pad), (pad, pad)) + ((0, 0),) * (f.ndim - 2)
            padded = np.pad(f, pad_spec, mode="reflect")
            u8p = np.clip(np.round(padded * 255.0), 0, 255).astype(np.uint8)
            mode = "L" if f.ndim == 2 else "RGB"
            blur_r = max(12.0, min(f.shape[0], f.shape[1]) * 0.10)
            low = np.asarray(Image.fromarray(u8p, mode=mode).filter(ImageFilter.GaussianBlur(radius=blur_r)), dtype=np.float32) / 255.0
            low = low[pad:-pad, pad:-pad]
            mean = np.mean(f, axis=(0, 1), keepdims=True)
            f = f * (1.0 - delight_strength) + np.clip(f - low + mean, 0.0, 1.0) * delight_strength

    folded = _apply_periodic_overlap_1d(f, axis=1, span=span_x, overlap_px=overlap_x)
    if span_y is not None and not horizontal_only:
        folded = _apply_periodic_overlap_1d(folded, axis=0, span=span_y, overlap_px=overlap_y)

    u8 = np.clip(np.round(folded * 255.0), 0, 255).astype(np.uint8)
    mode = "L" if u8.ndim == 2 else "RGB"
    im = Image.fromarray(u8, mode=mode)
    if im.size != (target_size, target_size):
        im = im.resize((target_size, target_size), Image.Resampling.LANCZOS)
    out = np.asarray(im, dtype=np.uint8)
    if is_normal and out.ndim == 3:
        out = convert_camera_normal_to_opengl(out, invert_r=False, invert_g=False, xy_scale=1.0, z_floor=0.22)
    return out


def _ensure_opengl_normal_handedness(nrm_u8: np.ndarray, hgt_u8: np.ndarray) -> tuple[np.ndarray, float, float]:
    """Verify & auto-correct OpenGL tangent-space normal handedness (+X right, +Y up) against height gradients.

    Gemini NB3 sometimes outputs OpenGL +X directly and sometimes camera-space flipped -X; checking
    `corr(nx, -dh/dx) > 0` and `corr(ny, +dh/dy) > 0` guarantees mathematically consistent OpenGL normals.
    """
    nf = nrm_u8.astype(np.float32) / 255.0 * 2.0 - 1.0
    hf = hgt_u8.astype(np.float32) / 255.0
    dhdx = np.gradient(hf, axis=1)
    dhdy = np.gradient(hf, axis=0)
    cx = float(np.corrcoef(nf[..., 0].ravel(), (-dhdx).ravel())[0, 1]) if float(nf[..., 0].std()) > 1e-4 and float(dhdx.std()) > 1e-4 else 0.0
    cy = float(np.corrcoef(nf[..., 1].ravel(), dhdy.ravel())[0, 1]) if float(nf[..., 1].std()) > 1e-4 and float(dhdy.std()) > 1e-4 else 0.0
    flip_x = cx < -0.02
    flip_y = cy < -0.02
    if flip_x or flip_y:
        out = nrm_u8.copy()
        if flip_x:
            out[..., 0] = (255 - out[..., 0].astype(np.int32)).astype(np.uint8)
            cx = -cx
        if flip_y:
            out[..., 1] = (255 - out[..., 1].astype(np.int32)).astype(np.uint8)
            cy = -cy
        return out, cx, cy
    return nrm_u8, cx, cy


def decode_wardrobe_pbr_sheet(
    sheet_img: Image.Image,
    spec: dict,
    *,
    master_size: int = 1024,
) -> dict[str, np.ndarray]:
    """Split a 2x2 Nano Banana 3 wardrobe PBR sheet into clean calibrated phase-locked seamless PBR channels."""
    q_alb, q_nrm, q_hgt, q_rgh = split_grid_sheet(sheet_img.convert("RGB"), cols=2, rows=2)

    alb = np.asarray(q_alb.resize((master_size, master_size), Image.Resampling.LANCZOS), dtype=np.uint8)
    hgt = clean_depth_map(
        np.asarray(q_hgt.convert("L").resize((master_size, master_size), Image.Resampling.LANCZOS), dtype=np.uint8)
    )
    nrm = convert_camera_normal_to_opengl(
        np.asarray(q_nrm.resize((master_size, master_size), Image.Resampling.LANCZOS), dtype=np.uint8),
        invert_r=True,
        invert_g=False,
        xy_scale=float(spec.get("normal_xy_scale", 1.0)),
        z_floor=0.24,
    )
    nrm, _, _ = _ensure_opengl_normal_handedness(nrm, hgt)
    rgh_raw = np.asarray(q_rgh.convert("L").resize((master_size, master_size), Image.Resampling.LANCZOS), dtype=np.float32) / 255.0

    # Calibrate roughness into physically plausible dielectric fabric/hide/fur bounds while preserving micro-contrast.
    r_lo, r_hi = spec.get("rough_range", (0.68, 0.96))
    p5, p95 = np.percentile(rgh_raw, (5.0, 95.0))
    if p95 - p5 > 0.04:
        r_norm = np.clip((rgh_raw - p5) / (p95 - p5), 0.0, 1.0)
        r_cal = r_lo + r_norm * (r_hi - r_lo)
    else:
        r_cal = np.clip(rgh_raw, r_lo, r_hi)
    rgh = np.clip(np.round(r_cal * 255.0), 0, 255).astype(np.uint8)

    horiz_only = bool(spec.get("horizontal_only", False))
    bb = float(spec.get("border_blend", 0.09))
    dl = float(spec.get("delight_strength", 0.22))
    phase_lock = bool(spec.get("phase_lock", False))

    if phase_lock:
        gray = (alb.astype(np.float32) @ np.array([0.299, 0.587, 0.114], dtype=np.float32)) / 255.0
        match_rows = spec.get("phase_match_y")
        gray_x = gray[int(match_rows[0] * master_size) : int(match_rows[1] * master_size)] if match_rows else gray
        ov_x = max(12, int(round(master_size * float(spec.get("phase_overlap", 0.035)))))
        ov_y = max(12, int(round(master_size * float(spec.get("phase_overlap", 0.035)))))
        min_frac = float(spec.get("phase_min_frac", 0.72))
        span_x = _find_best_periodic_span(gray_x, axis=1, overlap_px=ov_x, min_frac=min_frac)
        span_y = None if horiz_only else _find_best_periodic_span(gray, axis=0, overlap_px=ov_y, min_frac=min_frac)
        alb = _apply_periodic_crop_seamless(
            alb, span_x=span_x, overlap_x=ov_x, span_y=span_y, overlap_y=ov_y, target_size=master_size,
            delight_strength=dl, horizontal_only=horiz_only, is_normal=False,
        )
        nrm = _apply_periodic_crop_seamless(
            nrm, span_x=span_x, overlap_x=ov_x, span_y=span_y, overlap_y=ov_y, target_size=master_size,
            delight_strength=0.0, horizontal_only=horiz_only, is_normal=True,
        )
        hgt = _apply_periodic_crop_seamless(
            hgt, span_x=span_x, overlap_x=ov_x, span_y=span_y, overlap_y=ov_y, target_size=master_size,
            delight_strength=0.0, horizontal_only=horiz_only, is_normal=False,
        )
        rgh = _apply_periodic_crop_seamless(
            rgh, span_x=span_x, overlap_x=ov_x, span_y=span_y, overlap_y=ov_y, target_size=master_size,
            delight_strength=0.0, horizontal_only=horiz_only, is_normal=False,
        )
    elif horiz_only:
        alb = make_seamless_horizontal(alb, size=master_size, border_blend=bb, delight_strength=dl, is_normal=False)
        nrm = make_seamless_horizontal(nrm, size=master_size, border_blend=bb, is_normal=True)
        hgt = make_seamless_horizontal(hgt, size=master_size, border_blend=bb, is_normal=False)
        rgh = make_seamless_horizontal(rgh, size=master_size, border_blend=bb, is_normal=False)
    else:
        alb = make_seamless_tile(alb, size=master_size, border_blend=bb, delight_strength=dl, is_normal=False)
        nrm = make_seamless_tile(nrm, size=master_size, border_blend=bb, is_normal=True)
        hgt = make_seamless_tile(hgt, size=master_size, border_blend=bb, is_normal=False)
        rgh = make_seamless_tile(rgh, size=master_size, border_blend=bb, is_normal=False)

    ao, specular = derive_ao_and_specular_from_pbr(hgt, rgh, ao_floor=float(spec.get("ao_floor", 0.45)))
    return {
        "albedo": alb,
        "normal": nrm,
        "height": hgt,
        "roughness": rgh,
        "ao": ao,
        "specular": specular,
    }


def process_one_material(
    mat_name: str,
    *,
    masters_dir: Path,
    cache_dir: Path,
    master_size: int = 1024,
    model: str = DEFAULT_MODEL,
    backend: str = "rest",
    dry_run: bool = False,
    from_sheet: Path | None = None,
) -> dict:
    spec = MATERIAL_SPECS[mat_name]
    out_dir = masters_dir / mat_name
    out_dir.mkdir(parents=True, exist_ok=True)
    t0 = time.monotonic()

    ref_path = out_dir / f"{mat_name}_stageA_ref.png"
    if from_sheet is None:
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
            return {"material": mat_name, "stageA": stage_a_res}
        pretiled_path = build_pretiled_2x2_input(ref_path, out_dir / f"{mat_name}_input_2x2.png", quadrant_size=1024)
        inputs = (pretiled_path,)
    else:
        stage_a_res = {"status": "skipped_from_sheet"}
        inputs = ()

    sheet_path = out_dir / f"{mat_name}_nb3_2x2.png"
    req_b = NanoBananaRequest(
        prompt=build_wardrobe_pbr_prompt(spec["desc"], horizontal_only=bool(spec.get("horizontal_only", False))),
        input_paths=inputs,
        model=model,
        aspect_ratio="1:1",
        image_size="2K",
        thinking_level="high",
    )
    stage_b_res = run_nano_banana(
        req_b,
        sheet_path,
        cache_dir=cache_dir,
        backend=backend,
        dry_run=dry_run,
        from_image=from_sheet,
    )
    if dry_run:
        return {"material": mat_name, "stageA": stage_a_res, "stageB": stage_b_res}

    sheet_im = Image.open(sheet_path)
    maps = decode_wardrobe_pbr_sheet(sheet_im, spec, master_size=master_size)
    saved: dict[str, str] = {}
    for ch, arr in maps.items():
        p = out_dir / f"{mat_name}_{ch}.png"
        Image.fromarray(arr, mode="RGB" if arr.ndim == 3 else "L").save(p, format="PNG")
        saved[ch] = str(p)

    # Registration & seam diagnostics
    corr = None
    if ref_path.is_file():
        q_alb = split_grid_sheet(sheet_im.convert("RGB"), 2, 2)[0]
        ref_g = np.asarray(Image.open(ref_path).convert("L").resize((master_size, master_size), Image.Resampling.LANCZOS), dtype=np.float32)
        alb_g = np.asarray(q_alb.convert("L").resize((master_size, master_size), Image.Resampling.LANCZOS), dtype=np.float32)
        if float(ref_g.std()) > 1e-4 and float(alb_g.std()) > 1e-4:
            corr = round(float(np.corrcoef(ref_g.ravel(), alb_g.ravel())[0, 1]), 4)

    alb = maps["albedo"].astype(np.float32)
    lr_diff = round(float(np.mean(np.abs(alb[:, 0] - alb[:, -1]))), 2)
    tb_diff = round(float(np.mean(np.abs(alb[0, :] - alb[-1, :]))), 2)
    mean_rgb = [round(float(alb[..., c].mean()), 1) for c in range(3)]

    elapsed = round(time.monotonic() - t0, 1)
    print(
        f"[{mat_name:18s}] {elapsed:5.1f}s | A={stage_a_res['status']:9s} B={stage_b_res['status']:9s} | "
        f"corr={corr} | seamLR={lr_diff:4.1f} seamTB={tb_diff:4.1f} | meanRGB={mean_rgb}",
        flush=True,
    )
    return {
        "material": mat_name,
        "elapsedS": elapsed,
        "corr": corr,
        "seamLR": lr_diff,
        "seamTB": tb_diff,
        "meanRGB": mean_rgb,
        "horizontalOnly": bool(spec.get("horizontal_only", False)),
        "stageA": stage_a_res,
        "stageB": stage_b_res,
        "maps": saved,
    }


def main(argv: list[str] | None = None) -> int:
    load_env_api_key_if_missing()
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument(
        "--only",
        default="",
        help=f"Comma-separated material names (default: all of {','.join(MATERIAL_SPECS.keys())})",
    )
    ap.add_argument("--size", type=int, default=1024, help="Decoded master PBR map resolution (default: 1024)")
    ap.add_argument("--workers", type=int, default=3, help="Parallel API workers (default: 3)")
    ap.add_argument("--cache-dir", type=Path, default=default_shared_cache_dir(), help="Shared Nano Banana 3 cache dir")
    ap.add_argument("--out", type=Path, default=None, help="Masters output dir (default: <cache-dir>/wardrobe-masters)")
    ap.add_argument("--model", default=DEFAULT_MODEL)
    ap.add_argument("--backend", default="rest", choices=("auto", "sdk", "rest", "cli"))
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--from-sheet", type=Path, default=None, help="Replay an existing 2x2 PBR sheet PNG (requires single --only)")
    args = ap.parse_args(argv)

    names = [x.strip() for x in args.only.split(",") if x.strip()] if args.only.strip() else list(MATERIAL_SPECS.keys())
    unknown = [n for n in names if n not in MATERIAL_SPECS]
    if unknown:
        ap.error(f"Unknown wardrobe material(s): {', '.join(unknown)}. Valid: {', '.join(MATERIAL_SPECS.keys())}")
    if args.from_sheet is not None and len(names) != 1:
        ap.error("--from-sheet requires exactly one material in --only")

    masters_dir = args.out or (args.cache_dir / "wardrobe-masters")
    masters_dir.mkdir(parents=True, exist_ok=True)

    results: dict[str, dict] = {}
    with ThreadPoolExecutor(max_workers=max(1, min(args.workers, len(names)))) as pool:
        futs = {
            pool.submit(
                process_one_material,
                name,
                masters_dir=masters_dir,
                cache_dir=args.cache_dir,
                master_size=args.size,
                model=args.model,
                backend=args.backend,
                dry_run=args.dry_run,
                from_sheet=args.from_sheet,
            ): name
            for name in names
        }
        for fut in as_completed(futs):
            name = futs[fut]
            results[name] = fut.result()

    ordered = {name: results[name] for name in names}
    if not args.dry_run:
        summary_path = masters_dir / "wardrobe_pbr_manifest.json"
        summary_path.write_text(json.dumps(ordered, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(ordered, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
