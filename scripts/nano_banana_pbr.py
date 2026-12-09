#!/usr/bin/env python3
# Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
"""Shared offline Gemini Nano Banana 3 (`gemini-nano-banana-3`) PBR & mask extraction core.

Offline asset-pipeline utility shared across Waterworld (WebGPU One Continuum) and
Forestmodeler (plant/bark/leaf PBR bakes). Never imported or invoked at runtime.

Capabilities:
  1. Deterministic `gemini-nano-banana-3` transport with SHA-256 disk caching & `--dry-run`:
     - Uses `google.genai` SDK when installed,
     - Falls back to zero-dependency stdlib HTTPS Interactions API when `GEMINI_API_KEY` is set,
     - Falls back to the `gemini-api` CLI (`~/.local/bin/gemini-api`, macOS Keychain auth).
     - Enforces lossless `mime_type="image/png"` (never JPEG) and `thinking_level="high"`.
  2. Camera-space (`R = (1 - nx) / 2`) -> OpenGL tangent-space (`+X` right, `+Y` up, `+Z` out)
     normal-map conversion, unit renormalization, optional `xy_scale` and `z_floor` clamping.
  3. Exact nearest-hex RGB palette snapping in NumPy (eliminates palette drift / edge AA
     bleeding on semantic `_REGION` and material-ID masks).
  4. Relative-depth discontinuity & silhouette-spill cleanup for POM heightmaps and leaf
     thickness / subsurface-translucency masks.
  5. Strict periodic seamless tiling + low-frequency directional lighting ramp removal for
     tileable bark, stone, cobble, timber, stucco, thatch, and sailcloth textures.
  6. RGB edge-bleed dilation into alpha == 0 texels for transparent leaf/twig cutouts so
     GPU mipmaps never develop dark border fringes.
"""
from __future__ import annotations

import base64
from dataclasses import dataclass
import hashlib
import io
import json
import math
import os
from pathlib import Path
import shutil
import ssl
import subprocess
import tempfile
import urllib.error
import urllib.request

import numpy as np
from PIL import Image, ImageFilter
from scipy.ndimage import distance_transform_edt, median_filter

DEFAULT_MODEL = "gemini-nano-banana-3"
INTERACTIONS_URL = "https://generativelanguage.googleapis.com/v1beta/interactions"
DEFAULT_CACHE_DIR = Path(__file__).resolve().parents[1] / ".cache" / "nano-banana-3"


def hex_to_rgb(hex_color: str) -> tuple[int, int, int]:
    """Parse '#RRGGBB' or 'RRGGBB' into an (R, G, B) uint8 tuple."""
    s = hex_color.strip().lstrip("#")
    if len(s) != 6:
        raise ValueError(f"Expected 6-digit hex color, got {hex_color!r}")
    return (int(s[0:2], 16), int(s[2:4], 16), int(s[4:6], 16))


def snap_palette_hex(
    rgb_u8: np.ndarray,
    palette_hex: dict[str, str] | list[str],
    *,
    max_dist: float | None = None,
    unknown_index: int = 0,
    median_size: int = 0,
) -> tuple[np.ndarray, np.ndarray]:
    """Snap every pixel of an (H, W, 3+) uint8 mask to the nearest target hex color.

    Returns `(indices_u8, snapped_rgb_u8)` where `indices_u8` has shape `(H, W)` indexing into
    the ordered palette entries. If `max_dist` is set (Euclidean RGB distance in 0..441.67),
    pixels farther than `max_dist` from every target hex fall back to `unknown_index`.
    """
    arr = np.asarray(rgb_u8)
    if arr.ndim != 3 or arr.shape[2] < 3:
        raise ValueError(f"Expected (H, W, 3+) array, got shape {arr.shape}")
    rgb = arr[..., :3].astype(np.float32)

    hex_list = list(palette_hex.values()) if isinstance(palette_hex, dict) else list(palette_hex)
    if not hex_list:
        raise ValueError("palette_hex must contain at least one color")
    pal = np.array([hex_to_rgb(h) for h in hex_list], dtype=np.float32)  # (K, 3)

    # Squared Euclidean distance in RGB space: (H, W, K)
    diff = rgb[:, :, None, :] - pal[None, None, :, :]
    d2 = np.sum(diff * diff, axis=-1)
    idx = np.argmin(d2, axis=-1).astype(np.uint8)
    if max_dist is not None:
        min_d2 = np.take_along_axis(d2, idx[:, :, None], axis=-1)[..., 0]
        idx = np.where(min_d2 <= float(max_dist) ** 2, idx, np.uint8(unknown_index))
    if median_size and median_size >= 3:
        idx = median_filter(idx, size=int(median_size), mode="nearest").astype(np.uint8)

    pal_u8 = pal.astype(np.uint8)
    snapped = pal_u8[idx]
    return idx, snapped


def convert_camera_normal_to_opengl(
    normal_rgb_u8: np.ndarray,
    *,
    invert_r: bool = True,
    invert_g: bool = False,
    xy_scale: float = 1.0,
    z_floor: float = 0.25,
) -> np.ndarray:
    """Convert a Nano Banana 3 camera-space normal PNG to normalized OpenGL tangent-space RGB8.

    Nano Banana 3 quickstart convention encodes camera-space normals with flipped red channel:
      R = (1 - nx) / 2,  G = (1 + ny) / 2,  B = (1 + nz) / 2
    so `invert_r=True` recovers standard OpenGL tangent-space (`+X` right, `+Y` up, `+Z` out)
    expected by Waterworld (`js/wgsl/*`) and Forestmodeler (`assets/materials/textures/*`).
    """
    arr = np.asarray(normal_rgb_u8)
    if arr.ndim != 3 or arr.shape[2] < 3:
        raise ValueError(f"Expected (H, W, 3+) normal image, got {arr.shape}")
    f = arr[..., :3].astype(np.float32) / 255.0
    nx = (1.0 - 2.0 * f[..., 0]) if invert_r else (2.0 * f[..., 0] - 1.0)
    ny = (1.0 - 2.0 * f[..., 1]) if invert_g else (2.0 * f[..., 1] - 1.0)
    nz = 2.0 * f[..., 2] - 1.0

    nx = nx * float(xy_scale)
    ny = ny * float(xy_scale)
    nz = np.maximum(nz, float(z_floor))

    inv_len = 1.0 / np.maximum(np.sqrt(nx * nx + ny * ny + nz * nz), 1e-6)
    nx *= inv_len
    ny *= inv_len
    nz *= inv_len

    out = np.empty((arr.shape[0], arr.shape[1], 3), dtype=np.uint8)
    out[..., 0] = np.clip(np.round((nx * 0.5 + 0.5) * 255.0), 0, 255).astype(np.uint8)
    out[..., 1] = np.clip(np.round((ny * 0.5 + 0.5) * 255.0), 0, 255).astype(np.uint8)
    out[..., 2] = np.clip(np.round((nz * 0.5 + 0.5) * 255.0), 128, 255).astype(np.uint8)
    return out


def clean_depth_map(
    depth_u8: np.ndarray,
    *,
    alpha_mask: np.ndarray | None = None,
    erode_px: int = 1,
    discontinuity_threshold: float = 0.14,
    normalize_percentile: tuple[float, float] = (1.0, 99.0),
) -> np.ndarray:
    """Suppress flying-pixel depth spills, clean silhouette rims, and normalize relative relief.

    Relative depth from Nano Banana 3 is high-precision structurally (ideal for POM height and
    leaf thickness) but can carry occasional 1-2 px edge discontinuities. This removes isolated
    discontinuity spikes with a 3x3 median replacement and optionally erodes silhouette rims.
    """
    arr = np.asarray(depth_u8)
    if arr.ndim == 3:
        gray = arr[..., 0].astype(np.float32) / 255.0
    else:
        gray = arr.astype(np.float32) / 255.0

    med = median_filter(gray, size=3, mode="nearest")
    spike = np.abs(gray - med) > float(discontinuity_threshold)
    cleaned = np.where(spike, med, gray)

    if alpha_mask is not None:
        fg = np.asarray(alpha_mask) > 127
        if erode_px > 0 and fg.any():
            dist_in = distance_transform_edt(fg)
            interior = dist_in > float(erode_px)
            if interior.any():
                # Fill eroded rim pixels from nearest interior depth value to prevent background bleed.
                _, indices = distance_transform_edt(~interior, return_indices=True)
                rim_filled = cleaned[indices[0], indices[1]]
                cleaned = np.where(fg & ~interior, rim_filled, cleaned)
        valid = fg
    else:
        valid = np.ones_like(cleaned, dtype=bool)

    vals = cleaned[valid] if valid.any() else cleaned.ravel()
    lo, hi = np.percentile(vals, normalize_percentile)
    if hi - lo > 1e-4:
        norm = np.clip((cleaned - lo) / (hi - lo), 0.0, 1.0)
    else:
        norm = np.full_like(cleaned, 0.5)
    if alpha_mask is not None:
        norm = np.where(valid, norm, 0.0)
    return np.clip(np.round(norm * 255.0), 0, 255).astype(np.uint8)


def _periodic_blur(arr: np.ndarray, radius: float) -> np.ndarray:
    """Periodic wrap-around Gaussian blur on float32 (H, W) or (H, W, C) in [0, 1]."""
    pad = max(4, int(math.ceil(radius * 2.5)))
    pad_spec = ((pad, pad), (pad, pad)) + ((0, 0),) * (arr.ndim - 2)
    padded = np.pad(arr, pad_spec, mode="wrap")
    u8 = np.clip(np.round(padded * 255.0), 0, 255).astype(np.uint8)
    mode = "L" if arr.ndim == 2 else ("RGB" if arr.shape[2] == 3 else "RGBA")
    blurred = Image.fromarray(u8, mode=mode).filter(ImageFilter.GaussianBlur(radius=radius))
    out = np.asarray(blurred, dtype=np.float32) / 255.0
    return out[pad:-pad, pad:-pad]


def make_seamless_tile(
    img_u8: np.ndarray,
    *,
    size: int | None = None,
    border_blend: float = 0.14,
    delight_strength: float = 0.0,
    is_normal: bool = False,
    course_aligned: bool = False,
) -> np.ndarray:
    """Make an (H, W) or (H, W, 3) uint8 texture strictly periodic across U and V seams.

    Uses a half-period roll crossfade over a smooth cosine belt centered on the wrap seam,
    leaving the interior untouched while guaranteeing zero tile seam jumps. Set
    `course_aligned=True` for textures with an odd number of horizontal courses (e.g. 5-row
    thatch) so horizontal seams roll by `w//2` without shifting rows by half a course vertically.
    Optional `delight_strength` (0..1) flattens low-frequency illumination ramps without
    touching micro-contrast.
    """
    arr = np.asarray(img_u8)
    pil_mode = "L" if arr.ndim == 2 else "RGB"
    im = Image.fromarray(arr[..., :3] if arr.ndim == 3 else arr, mode=pil_mode)
    if size is not None and im.size != (size, size):
        im = im.resize((size, size), Image.Resampling.LANCZOS)
    f = np.asarray(im, dtype=np.float32) / 255.0

    h, w = f.shape[:2]
    if delight_strength > 0.0 and not is_normal:
        low = _periodic_blur(f, radius=max(8.0, min(h, w) * 0.10))
        mean = np.mean(f, axis=(0, 1), keepdims=True)
        flattened = np.clip(f - low + mean, 0.0, 1.0)
        f = f * (1.0 - delight_strength) + flattened * delight_strength

    if course_aligned:
        bx = max(4, int(round(w * float(border_blend))))
        x = np.arange(w, dtype=np.float32)
        dx = np.minimum(x, w - 1 - x)
        wx = 0.5 - 0.5 * np.cos(np.pi * np.clip(dx / float(bx), 0.0, 1.0))
        wx_b = wx[None, :, None] if f.ndim == 3 else wx[None, :]
        rx = np.roll(f, w // 2, axis=1)
        blended = f * wx_b + rx * (1.0 - wx_b)
        by = max(2, int(round(h * max(0.03, float(border_blend) * 0.5))))
        for k in range(by):
            t = 0.5 * (1.0 - np.cos(np.pi * (k + 0.5) / by))
            mid_edge = 0.5 * (blended[k] + blended[h - 1 - k])
            blended[k] = blended[k] * (0.5 + 0.5 * t) + mid_edge * (0.5 - 0.5 * t)
            blended[h - 1 - k] = blended[h - 1 - k] * (0.5 + 0.5 * t) + mid_edge * (0.5 - 0.5 * t)
    else:
        # Smooth periodic crossfade across both horizontal and vertical wrap boundaries.
        bx = max(4, int(round(w * float(border_blend))))
        by = max(4, int(round(h * float(border_blend))))
        x = np.arange(w, dtype=np.float32)
        y = np.arange(h, dtype=np.float32)
        dx = np.minimum(x, w - 1 - x)
        dy = np.minimum(y, h - 1 - y)
        wx = np.clip(dx / float(bx), 0.0, 1.0)
        wy = np.clip(dy / float(by), 0.0, 1.0)
        # Cosine ease so derivative vanishes at seam and blend edge.
        wx = 0.5 - 0.5 * np.cos(np.pi * wx)
        wy = 0.5 - 0.5 * np.cos(np.pi * wy)
        weight = wy[:, None] * wx[None, :]
        if f.ndim == 3:
            weight = weight[:, :, None]

        rolled = np.roll(np.roll(f, h // 2, axis=0), w // 2, axis=1)
        blended = f * weight + rolled * (1.0 - weight)

    out = np.clip(np.round(blended * 255.0), 0, 255).astype(np.uint8)
    if is_normal and out.ndim == 3:
        out = convert_camera_normal_to_opengl(out, invert_r=False, invert_g=False, xy_scale=1.0, z_floor=0.20)
    return out


def bleed_rgba_cutout(rgba_u8: np.ndarray, *, alpha_threshold: int = 16) -> np.ndarray:
    """Dilate foreground RGB into transparent texels so GPU mipmaps never darken leaf edges."""
    arr = np.asarray(rgba_u8, dtype=np.uint8).copy()
    if arr.ndim != 3 or arr.shape[2] != 4:
        raise ValueError(f"Expected (H, W, 4) RGBA image, got {arr.shape}")
    fg = arr[..., 3] >= int(alpha_threshold)
    if not fg.any() or fg.all():
        return arr
    _, indices = distance_transform_edt(~fg, return_indices=True)
    bled_rgb = arr[indices[0], indices[1], :3]
    arr[..., :3] = np.where(fg[:, :, None], arr[..., :3], bled_rgb)
    return arr


def derive_ao_and_specular_from_pbr(
    height_u8: np.ndarray,
    rough_u8: np.ndarray,
    *,
    ao_floor: float = 0.55,
    spec_high: float = 0.35,
) -> tuple[np.ndarray, np.ndarray]:
    """Derive cavity AO and dielectric specular reflectance from height + roughness maps."""
    h = np.asarray(height_u8, dtype=np.float32) / 255.0
    if h.ndim == 3:
        h = h[..., 0]
    r = np.asarray(rough_u8, dtype=np.float32) / 255.0
    if r.ndim == 3:
        r = r[..., 0]
    local_mean = _periodic_blur(h, radius=max(4.0, h.shape[0] * 0.025))
    cavity = np.clip((local_mean - h) * 2.2, 0.0, 1.0)
    ao = np.clip(1.0 - cavity * (1.0 - float(ao_floor)), float(ao_floor), 1.0)
    spec = np.clip((1.0 - r * 0.72) * float(spec_high), 0.04, 0.65)
    return (
        np.clip(np.round(ao * 255.0), 0, 255).astype(np.uint8),
        np.clip(np.round(spec * 255.0), 0, 255).astype(np.uint8),
    )


def split_grid_sheet(img: Image.Image, cols: int, rows: int) -> list[Image.Image]:
    """Split a uniform (cols x rows) packed contact/shader sheet into ordered cell images."""
    w, h = img.size
    cw = w // cols
    ch = h // rows
    cells: list[Image.Image] = []
    for r in range(rows):
        for c in range(cols):
            cells.append(img.crop((c * cw, r * ch, (c + 1) * cw, (r + 1) * ch)))
    return cells


def build_pretiled_2x2_input(src_path: Path, out_path: Path, *, quadrant_size: int = 1024) -> Path:
    """Pre-tile a single reference image into an exact 2x2 grid `[src | src] / [src | src]`.

    Sending a pre-tiled 2x2 image lets `gemini-nano-banana-3` transform each quadrant IN PLACE
    at strict 1:1 pixel coordinates instead of recompositing/zooming quadrants independently.
    """
    im = Image.open(src_path).convert("RGB")
    if im.size != (quadrant_size, quadrant_size):
        im = im.resize((quadrant_size, quadrant_size), Image.Resampling.LANCZOS)
    sheet = Image.new("RGB", (quadrant_size * 2, quadrant_size * 2))
    sheet.paste(im, (0, 0))
    sheet.paste(im, (quadrant_size, 0))
    sheet.paste(im, (0, quadrant_size))
    sheet.paste(im, (quadrant_size, quadrant_size))
    out_path = Path(out_path)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(out_path, format="PNG")
    return out_path


@dataclass(frozen=True)
class NanoBananaRequest:
    prompt: str
    input_paths: tuple[Path, ...] = ()
    model: str = DEFAULT_MODEL
    aspect_ratio: str = "1:1"
    image_size: str = "2K"
    thinking_level: str = "high"
    transparent_background: bool = False

    def response_format(self) -> dict:
        fmt: dict[str, object] = {
            "type": "image",
            "mime_type": "image/png",
            "aspect_ratio": self.aspect_ratio,
            "image_size": self.image_size,
        }
        if self.transparent_background:
            fmt["background"] = "transparent"
        return fmt

    def cache_key(self) -> str:
        h = hashlib.sha256()
        meta = {
            "model": self.model,
            "prompt": self.prompt,
            "aspect_ratio": self.aspect_ratio,
            "image_size": self.image_size,
            "thinking_level": self.thinking_level,
            "transparent_background": self.transparent_background,
        }
        h.update(json.dumps(meta, sort_keys=True).encode("utf-8"))
        for p in self.input_paths:
            h.update(b"\x00")
            h.update(Path(p).read_bytes())
        return h.hexdigest()[:24]

    def build_rest_payload(self) -> dict:
        contents: list[dict] = []
        for p in self.input_paths:
            raw = Path(p).read_bytes()
            ext = Path(p).suffix.lower()
            mime = "image/png" if ext == ".png" else ("image/webp" if ext == ".webp" else "image/jpeg")
            contents.append({
                "type": "image",
                "mime_type": mime,
                "data": base64.b64encode(raw).decode("ascii"),
            })
        contents.append({"type": "text", "text": self.prompt})
        return {
            "model": self.model,
            "input": [{"type": "user_input", "content": contents}],
            "generation_config": {"thinking_level": self.thinking_level},
            "response_format": self.response_format(),
            "stream": False,
        }

    def build_cli_command(self, out_path: Path) -> list[str]:
        body = {
            "generation_config": {"thinking_level": self.thinking_level},
            "response_format": self.response_format(),
        }
        cmd = [
            shutil.which("gemini-api") or "gemini-api",
            "image",
            self.prompt,
            "-m", self.model,
            "--aspect-ratio", self.aspect_ratio,
            "--image-size", self.image_size,
            "--body", json.dumps(body),
            "--out", str(out_path),
        ]
        for p in self.input_paths:
            cmd.extend(["-i", str(p)])
        return cmd


def _resolve_api_key() -> str | None:
    """Resolve GEMINI_API_KEY / GOOGLE_API_KEY from env, repo .env.local/.env, or ~/.env (never logged)."""
    for var in ("GEMINI_API_KEY", "GOOGLE_API_KEY"):
        val = os.environ.get(var)
        if val and val.strip():
            return val.strip()
    repo_root = Path(__file__).resolve().parents[1]
    candidates = (repo_root / ".env.local", repo_root / ".env", Path.home() / ".env")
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
                        return v
        except OSError:
            continue
    return None


def _extract_png_from_interaction_dict(data: dict) -> bytes:
    for step in data.get("steps") or data.get("outputs") or []:
        if isinstance(step, dict):
            if step.get("type") == "image" and step.get("data"):
                return base64.b64decode(step["data"])
            for item in step.get("content") or []:
                if isinstance(item, dict) and item.get("type") == "image" and item.get("data"):
                    return base64.b64decode(item["data"])
    raise RuntimeError(f"No image data found in Nano Banana 3 response keys={list(data.keys())}")


def run_nano_banana(
    req: NanoBananaRequest,
    out_path: Path,
    *,
    cache_dir: Path = DEFAULT_CACHE_DIR,
    backend: str = "auto",
    dry_run: bool = False,
    from_image: Path | None = None,
) -> dict:
    """Execute or replay a Nano Banana 3 request, returning provenance metadata.

    - `from_image`: skip the API and copy/load a pre-generated PNG sheet directly.
    - `dry_run`: write no network request; return the redacted request envelope & cache key.
    - `backend`: 'auto' | 'sdk' | 'rest' | 'cli'.
    """
    out_path = Path(out_path)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    key = req.cache_key()

    if from_image is not None:
        src = Path(from_image)
        if not src.is_file():
            raise FileNotFoundError(f"--from-sheet image not found: {src}")
        im = Image.open(src)
        im.save(out_path, format="PNG")
        return {
            "status": "replayed",
            "cacheKey": key,
            "model": req.model,
            "source": str(src),
            "outPath": str(out_path),
            "sha256": hashlib.sha256(out_path.read_bytes()).hexdigest(),
        }

    cached_png = Path(cache_dir) / f"{key}.png"
    if cached_png.is_file():
        shutil.copyfile(cached_png, out_path)
        return {
            "status": "cache_hit",
            "cacheKey": key,
            "model": req.model,
            "outPath": str(out_path),
            "sha256": hashlib.sha256(out_path.read_bytes()).hexdigest(),
        }

    if dry_run:
        return {
            "status": "dry_run",
            "cacheKey": key,
            "model": req.model,
            "thinking_level": req.thinking_level,
            "response_format": req.response_format(),
            "inputs": [str(p) for p in req.input_paths],
            "outPath": str(out_path),
            "cliCommand": req.build_cli_command(out_path),
        }

    api_key = _resolve_api_key()
    chosen = backend
    if chosen == "auto":
        try:
            import google.genai  # noqa: F401
            chosen = "sdk" if api_key else ("cli" if shutil.which("gemini-api") else "sdk")
        except ImportError:
            chosen = "rest" if api_key else ("cli" if shutil.which("gemini-api") else "rest")

    png_bytes: bytes | None = None
    if chosen == "sdk":
        from google import genai
        client = genai.Client(api_key=api_key) if api_key else genai.Client()
        payload = req.build_rest_payload()
        interaction = client.interactions.create(
            model=req.model,
            input=payload["input"],
            thinking_level=req.thinking_level,
            response_format=req.response_format(),
        )
        for step in getattr(interaction, "steps", None) or []:
            if getattr(step, "type", None) != "model_output":
                continue
            for item in getattr(step, "content", None) or []:
                if getattr(item, "type", None) == "image" and getattr(item, "data", None):
                    raw = item.data
                    png_bytes = base64.b64decode(raw) if isinstance(raw, str) else bytes(raw)
                    break
            if png_bytes:
                break
        if not png_bytes:
            raise RuntimeError("google-genai SDK returned no image bytes")
    elif chosen == "rest":
        if not api_key:
            raise RuntimeError(
                "GEMINI_API_KEY is not set and `gemini-api` CLI is unavailable. "
                "Export GEMINI_API_KEY or run `gemini-api configure --api-key ...`."
            )
        payload_bytes = json.dumps(req.build_rest_payload()).encode("utf-8")
        cafile = os.environ.get("SSL_CERT_FILE") or os.environ.get("REQUESTS_CA_BUNDLE")
        ctx = ssl.create_default_context(cafile=cafile) if cafile and Path(cafile).is_file() else ssl.create_default_context()
        resp_data = None
        last_err: Exception | None = None
        for attempt in range(3):
            http_req = urllib.request.Request(
                INTERACTIONS_URL,
                data=payload_bytes,
                method="POST",
                headers={
                    "Content-Type": "application/json",
                    "x-goog-api-key": api_key,
                },
            )
            try:
                with urllib.request.urlopen(http_req, timeout=180, context=ctx) as resp:
                    resp_data = json.loads(resp.read().decode("utf-8"))
                break
            except urllib.error.HTTPError as exc:
                body = exc.read().decode("utf-8", errors="replace")[:600]
                last_err = RuntimeError(f"Nano Banana 3 HTTP {exc.code}: {body}")
                if exc.code in (429, 500, 502, 503, 504) and attempt < 2:
                    import time
                    time.sleep(3.0 * (attempt + 1))
                    continue
                raise last_err from exc
            except (urllib.error.URLError, TimeoutError) as exc:
                last_err = exc
                if attempt < 2:
                    import time
                    time.sleep(3.0 * (attempt + 1))
                    continue
                raise
        if resp_data is None:
            raise last_err or RuntimeError("Nano Banana 3 request failed with no response")
        png_bytes = _extract_png_from_interaction_dict(resp_data)
    elif chosen == "cli":
        with tempfile.TemporaryDirectory(prefix="nb3-cli-") as td:
            tmp_out = Path(td) / "out.png"
            cmd = req.build_cli_command(tmp_out)
            proc = subprocess.run(cmd, capture_output=True, text=True)
            if proc.returncode != 0:
                raise RuntimeError(f"gemini-api failed (exit {proc.returncode}): {proc.stderr.strip() or proc.stdout.strip()}")
            produced = Path(proc.stdout.strip().splitlines()[-1]) if proc.stdout.strip() else tmp_out
            if not produced.is_file():
                produced = tmp_out
            png_bytes = produced.read_bytes()
    else:
        raise ValueError(f"Unknown backend {chosen!r}")

    # Normalize output to lossless PNG so downstream pipelines always read exact RGBA/RGB bytes.
    im = Image.open(io.BytesIO(png_bytes))
    buf = io.BytesIO()
    im.save(buf, format="PNG")
    final_bytes = buf.getvalue()
    Path(cache_dir).mkdir(parents=True, exist_ok=True)
    cached_png.write_bytes(final_bytes)
    out_path.write_bytes(final_bytes)
    return {
        "status": "generated",
        "backend": chosen,
        "cacheKey": key,
        "model": req.model,
        "outPath": str(out_path),
        "sha256": hashlib.sha256(final_bytes).hexdigest(),
    }
