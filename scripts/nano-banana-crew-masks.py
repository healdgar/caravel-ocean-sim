#!/usr/bin/env python3
# Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
"""Pipeline 1: Multi-view Gemini Nano Banana 3 semantic `_REGION`, facial & cloth mask projector.

Renders a packed 6-view orthographic turnaround sheet directly from a Waterworld crew or
wardrobe `body.glb`, calls `gemini-nano-banana-3` ONCE on the packed sheet (preserving
cross-view semantic consistency), snaps decoded pixels to exact palette hex codes, and
z-buffer back-projects the labels onto every vertex of `body.glb`.

Drop-in complement to `scripts/crew_regions.py` and `scripts/add-crew-eyeballs.py`:
  - Writes `_REGION` (0=PAINT, 1=SHIRT, 2=TROUSERS, 3=SKIN, 4=HAIR) in-place with `--write`
  - Saves fine sub-masks (`orbit_eyelid`, `lips`, `leather_metal_trim`) to `<out>/submasks.npz`
  - Optional `--cloth-masks` pass extracts cloth wind-flutter weights + rain porosity masks

Usage:
  python3 scripts/nano-banana-crew-masks.py assets/crew/continuum/captain/body.glb --out out/nb3-captain --dry-run
  python3 scripts/nano-banana-crew-masks.py assets/crew/continuum/captain/body.glb --out out/nb3-captain --write
  python3 scripts/nano-banana-crew-masks.py assets/crew/continuum/captain/body.glb --out out/nb3-captain --from-sheet mask_sheet.png --write
"""
from __future__ import annotations

import argparse
from collections import deque
from dataclasses import dataclass
import io
import json
from pathlib import Path
import struct
import sys

import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent))
from nano_banana_pbr import (
    DEFAULT_MODEL,
    NanoBananaRequest,
    hex_to_rgb,
    run_nano_banana,
    snap_palette_hex,
    split_grid_sheet,
)

# Exact `_REGION` codes expected by `js/wgsl/crew-continuum.js` & `scripts/crew_regions.py`:
PAINT, SHIRT, TROUSERS, SKIN, HAIR = 0, 1, 2, 3, 4

# High-separation flat hex contract for Nano Banana 3 (background is pure black #000000).
CREW_MASK_PALETTE: dict[str, str] = {
    "background": "#000000",
    "skin": "#FFCC66",        # -> SKIN (3)
    "shirt": "#0066FF",       # -> SHIRT (1) (doublet, tunic, sleeves, collar shirt)
    "trousers": "#00CC44",    # -> TROUSERS (2) (hose, breeches, skirt)
    "leather_trim": "#FF00FF",# -> PAINT (0) (belts, boots, buckles, pouches, metal trim, paint)
    "eyelid_orbit": "#FF2200",# -> SKIN (3) + fine eyelid/orbital landmark sub-mask
    "lips": "#880044",        # -> SKIN (3) + fine lip sub-mask
    "hair_brow": "#00EEFF",   # -> HAIR (4) / PAINT depending on bald-body policy
}

PALETTE_NAMES = list(CREW_MASK_PALETTE.keys())

CLASS_TO_REGION: dict[str, int] = {
    "background": PAINT,
    "skin": SKIN,
    "shirt": SHIRT,
    "trousers": TROUSERS,
    "leather_trim": PAINT,
    "eyelid_orbit": SKIN,
    "lips": SKIN,
    # Dressed bodies in Waterworld are bald (groom comes from hair-continuum); keep painted brows as PAINT by default.
    "hair_brow": PAINT,
}

GLB_TYPES = {5120: np.int8, 5121: np.uint8, 5122: np.int16, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}
GLB_SIZES = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}


@dataclass(frozen=True)
class OrthoCamera:
    name: str
    center: tuple[float, float, float]
    right: tuple[float, float, float]
    up: tuple[float, float, float]
    forward: tuple[float, float, float]  # unit vector pointing FROM target TOWARD camera
    half_w: float
    half_h: float
    priority: float = 1.0


def read_glb_mesh(path: Path) -> dict:
    """Read primary mesh primitive (`POSITION`, `NORMAL`, `TEXCOORD_0`, `indices`, albedo, `_REGION`)."""
    data = Path(path).read_bytes()
    if data[:4] != b"glTF":
        raise ValueError(f"Not a binary GLB file: {path}")
    json_len = struct.unpack("<I", data[12:16])[0]
    doc = json.loads(data[20 : 20 + json_len].decode("utf-8"))
    bin_start = 20 + json_len + 8

    def read_acc(idx: int) -> tuple[np.ndarray, int]:
        a = doc["accessors"][idx]
        bv = doc["bufferViews"][a["bufferView"]]
        dt = GLB_TYPES[a["componentType"]]
        comp = GLB_SIZES[a["type"]]
        off = bin_start + bv.get("byteOffset", 0) + a.get("byteOffset", 0)
        stride = bv.get("byteStride") or comp * np.dtype(dt).itemsize
        if stride != comp * np.dtype(dt).itemsize:
            raise ValueError(f"Interleaved accessor {idx} unsupported")
        arr = np.frombuffer(data, dtype=dt, count=a["count"] * comp, offset=off).reshape(a["count"], comp)
        return arr.copy(), off

    prim = doc["meshes"][0]["primitives"][0]
    attrs = prim["attributes"]
    P, _ = read_acc(attrs["POSITION"])
    P = P.astype(np.float32)
    F, _ = read_acc(prim["indices"])
    F = F.reshape(-1, 3).astype(np.int32)
    UV = read_acc(attrs["TEXCOORD_0"])[0].astype(np.float32) if "TEXCOORD_0" in attrs else np.zeros((len(P), 2), np.float32)

    if "NORMAL" in attrs:
        N = read_acc(attrs["NORMAL"])[0].astype(np.float32)
    else:
        N = compute_vertex_normals(P, F)

    albedo_rgb = None
    mat_idx = prim.get("material")
    if mat_idx is not None:
        pbr = doc["materials"][mat_idx].get("pbrMetallicRoughness", {})
        bct = pbr.get("baseColorTexture")
        if bct is not None:
            tex = doc["textures"][bct["index"]]
            img_meta = doc["images"][tex["source"]]
            if "bufferView" in img_meta:
                bv = doc["bufferViews"][img_meta["bufferView"]]
                off = bin_start + bv.get("byteOffset", 0)
                im = Image.open(io.BytesIO(data[off : off + bv["byteLength"]])).convert("RGB")
                albedo_rgb = np.asarray(im, dtype=np.uint8)

    region_info = None
    if "_REGION" in attrs:
        reg_arr, reg_off = read_acc(attrs["_REGION"])
        region_info = (reg_arr, reg_off)

    return {
        "positions": P,
        "normals": N,
        "uvs": UV,
        "faces": F,
        "albedo_rgb": albedo_rgb,
        "region_info": region_info,
    }


def compute_vertex_normals(P: np.ndarray, F: np.ndarray) -> np.ndarray:
    v0, v1, v2 = P[F[:, 0]], P[F[:, 1]], P[F[:, 2]]
    fn = np.cross(v1 - v0, v2 - v0)
    N = np.zeros_like(P, dtype=np.float32)
    np.add.at(N, F[:, 0], fn)
    np.add.at(N, F[:, 1], fn)
    np.add.at(N, F[:, 2], fn)
    lens = np.linalg.norm(N, axis=1, keepdims=True)
    return N / np.maximum(lens, 1e-8)


def build_turnaround_cameras(P: np.ndarray) -> list[OrthoCamera]:
    """Construct 6 canonical orthographic cameras (3x2 sheet) from mesh bounds."""
    lo = P.min(axis=0)
    hi = P.max(axis=0)
    mid = 0.5 * (lo + hi)
    span = hi - lo
    half_h = float(max(span[1], 0.5) * 0.56)
    half_w = float(max(span[0], span[2], span[1] * 0.65) * 0.56)
    full_half = max(half_h, half_w)

    # Head closeup targets top 17% of body height (face/eyelids/lips/collar).
    head_cy = float(lo[1] + span[1] * 0.89)
    head_half = float(max(span[1] * 0.145, 0.18))

    return [
        OrthoCamera("front", (float(mid[0]), float(mid[1]), float(mid[2])), (1, 0, 0), (0, 1, 0), (0, 0, 1), full_half, full_half, 1.0),
        OrthoCamera("back", (float(mid[0]), float(mid[1]), float(mid[2])), (-1, 0, 0), (0, 1, 0), (0, 0, -1), full_half, full_half, 1.0),
        OrthoCamera("left", (float(mid[0]), float(mid[1]), float(mid[2])), (0, 0, 1), (0, 1, 0), (-1, 0, 0), full_half, full_half, 0.9),
        OrthoCamera("right", (float(mid[0]), float(mid[1]), float(mid[2])), (0, 0, -1), (0, 1, 0), (1, 0, 0), full_half, full_half, 0.9),
        OrthoCamera("face_closeup", (float(mid[0]), head_cy, float(mid[2])), (1, 0, 0), (0, 1, 0), (0, 0, 1), head_half, head_half, 2.2),
        OrthoCamera("top", (float(mid[0]), float(mid[1]), float(mid[2])), (1, 0, 0), (0, 0, -1), (0, 1, 0), full_half, full_half, 0.8),
    ]


def project_vertices(P: np.ndarray, cam: OrthoCamera, tile_size: int) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Project 3D points into orthographic tile pixel space `(sx, sy, depth)` (larger depth = closer)."""
    rel = P - np.array(cam.center, dtype=np.float32)
    r = np.array(cam.right, dtype=np.float32)
    u = np.array(cam.up, dtype=np.float32)
    f = np.array(cam.forward, dtype=np.float32)
    x = rel @ r
    y = rel @ u
    z = rel @ f
    sx = (x / cam.half_w * 0.5 + 0.5) * (tile_size - 1)
    sy = (0.5 - y / cam.half_h * 0.5) * (tile_size - 1)
    return sx, sy, z


def _splat_dense_ortho_view(
    P: np.ndarray,
    N: np.ndarray,
    UV: np.ndarray,
    F: np.ndarray,
    albedo_rgb: np.ndarray | None,
    cam: OrthoCamera,
    tile_size: int,
) -> tuple[np.ndarray, np.ndarray]:
    """Ultra-fast vectorized Z-buffer rasterizer for dense meshes (200k-1.2M vertices).

    Samples vertices + triangle centroids + edge midpoints (on zoomed views), sorts by depth,
    scatters in pure NumPy (~0.25s per 1M-vertex view), and fills any isolated 1-px interior holes.
    """
    cam_f = np.array(cam.forward, dtype=np.float32)
    # Sample albedo at vertices
    if albedo_rgb is not None:
        th, tw = albedo_rgb.shape[:2]
        uu = np.clip(np.round((UV[:, 0] % 1.0) * (tw - 1)).astype(np.int32), 0, tw - 1)
        vv = np.clip(np.round((UV[:, 1] % 1.0) * (th - 1)).astype(np.int32), 0, th - 1)
        vcol = albedo_rgb[vv, uu].astype(np.float32)
    else:
        vcol = np.full((len(P), 3), 200.0, dtype=np.float32)

    ndotl = np.clip(N @ cam_f, 0.0, 1.0)
    vshaded = np.clip(vcol * (0.76 + 0.24 * ndotl)[:, None], 0.0, 255.0).astype(np.uint8)

    # Gather front-facing vertices + face centroids (plus edge midpoints for zoomed closeup views)
    v_keep = (N @ cam_f) > -0.15
    pts_list = [P[v_keep]]
    col_list = [vshaded[v_keep]]

    v0, v1, v2 = P[F[:, 0]], P[F[:, 1]], P[F[:, 2]]
    fn = np.cross(v1 - v0, v2 - v0)
    f_keep = (fn @ cam_f) > 0.0
    if f_keep.any():
        F_vis = F[f_keep]
        c_pos = (P[F_vis[:, 0]] + P[F_vis[:, 1]] + P[F_vis[:, 2]]) * (1.0 / 3.0)
        c_col = (
            (vshaded[F_vis[:, 0]].astype(np.uint16) + vshaded[F_vis[:, 1]] + vshaded[F_vis[:, 2]]) // 3
        ).astype(np.uint8)
        pts_list.append(c_pos)
        col_list.append(c_col)
        if cam.priority > 1.5:
            # Zoomed face closeup: add 3 edge midpoints per face inside the view frustum for watertight coverage
            sx_c, sy_c, _ = project_vertices(c_pos, cam, tile_size)
            in_zoom = (sx_c >= -4) & (sx_c < tile_size + 4) & (sy_c >= -4) & (sy_c < tile_size + 4)
            Fz = F_vis[in_zoom]
            if len(Fz) > 0:
                for a, b in ((0, 1), (1, 2), (2, 0)):
                    pts_list.append(0.5 * (P[Fz[:, a]] + P[Fz[:, b]]))
                    col_list.append(((vshaded[Fz[:, a]].astype(np.uint16) + vshaded[Fz[:, b]]) >> 1).astype(np.uint8))

    all_p = np.vstack(pts_list)
    all_c = np.vstack(col_list)
    sx, sy, sz = project_vertices(all_p, cam, tile_size)
    ix = np.floor(sx).astype(np.int32)
    iy = np.floor(sy).astype(np.int32)
    inb = (ix >= 0) & (ix < tile_size) & (iy >= 0) & (iy < tile_size)
    ix, iy, sz, all_c = ix[inb], iy[inb], sz[inb], all_c[inb]

    # Sort ascending by depth so nearest point wins the overwrite at each pixel.
    order = np.argsort(sz, kind="mergesort")
    ix, iy, sz, all_c = ix[order], iy[order], sz[order], all_c[order]

    img = np.zeros((tile_size, tile_size, 3), dtype=np.uint8)
    zbuf = np.full((tile_size, tile_size), -1e9, dtype=np.float32)
    zbuf[iy, ix] = sz
    img[iy, ix] = all_c

    # 1-pass interior hole fill (pixels surrounded by >=3 valid neighbors get median/max-z neighbor)
    valid = zbuf > -1e8
    if valid.any():
        pad_v = np.pad(valid, 1, mode="constant", constant_values=False)
        cnt = (
            pad_v[:-2, 1:-1].astype(np.uint8)
            + pad_v[2:, 1:-1].astype(np.uint8)
            + pad_v[1:-1, :-2].astype(np.uint8)
            + pad_v[1:-1, 2:].astype(np.uint8)
        )
        holes = (~valid) & (cnt >= 3)
        if holes.any():
            pad_z = np.pad(zbuf, 1, mode="constant", constant_values=-1e9)
            pad_i = np.pad(img, ((1, 1), (1, 1), (0, 0)), mode="constant", constant_values=0)
            hy, hx = np.nonzero(holes)
            for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
                nz = pad_z[hy + 1 + dy, hx + 1 + dx]
                better = nz > zbuf[hy, hx]
                if better.any():
                    zbuf[hy[better], hx[better]] = nz[better]
                    img[hy[better], hx[better]] = pad_i[hy[better] + 1 + dy, hx[better] + 1 + dx]

    return img, zbuf


def render_ortho_view(
    P: np.ndarray,
    N: np.ndarray,
    UV: np.ndarray,
    F: np.ndarray,
    albedo_rgb: np.ndarray | None,
    cam: OrthoCamera,
    tile_size: int = 512,
) -> tuple[np.ndarray, np.ndarray]:
    """Fast pure-NumPy orthographic depth-buffered triangle rasterizer.

    Uses exact barycentric scan conversion on coarse meshes (`<= 60k` verts) and vectorized
    sub-pixel Z-buffer splatting on dense scanned/sculpted meshes (`> 60k` verts).
    """
    if len(P) > 60_000:
        return _splat_dense_ortho_view(P, N, UV, F, albedo_rgb, cam, tile_size)
    sx, sy, sz = project_vertices(P, cam, tile_size)
    # Screen coordinates per face: (M, 3)
    x0, x1, x2 = sx[F[:, 0]], sx[F[:, 1]], sx[F[:, 2]]
    y0, y1, y2 = sy[F[:, 0]], sy[F[:, 1]], sy[F[:, 2]]
    z0, z1, z2 = sz[F[:, 0]], sz[F[:, 1]], sz[F[:, 2]]

    # Signed screen area (counter-clockwise in Y-down screen coords is negative for front-facing in right-handed ortho).
    # Use 3D face normal dot camera forward for robust culling independent of winding conventions.
    fn = np.cross(P[F[:, 1]] - P[F[:, 0]], P[F[:, 2]] - P[F[:, 0]])
    cam_f = np.array(cam.forward, dtype=np.float32)
    facing_3d = fn @ cam_f
    area = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0)
    valid = (facing_3d > 0.0) & (np.abs(area) > 1e-4)

    min_x = np.floor(np.minimum(np.minimum(x0, x1), x2)).astype(np.int32)
    max_x = np.ceil(np.maximum(np.maximum(x0, x1), x2)).astype(np.int32)
    min_y = np.floor(np.minimum(np.minimum(y0, y1), y2)).astype(np.int32)
    max_y = np.ceil(np.maximum(np.maximum(y0, y1), y2)).astype(np.int32)
    valid &= (max_x >= 0) & (min_x < tile_size) & (max_y >= 0) & (min_y < tile_size)

    # Flat per-vertex albedo lookup (much faster than per-pixel UV interpolation, crisp enough for 512px turnarounds).
    if albedo_rgb is not None:
        th, tw = albedo_rgb.shape[:2]
        uu = np.clip(np.round((UV[:, 0] % 1.0) * (tw - 1)).astype(np.int32), 0, tw - 1)
        vv = np.clip(np.round((UV[:, 1] % 1.0) * (th - 1)).astype(np.int32), 0, th - 1)
        vcol = albedo_rgb[vv, uu].astype(np.float32)
    else:
        vcol = np.full((len(P), 3), 200.0, dtype=np.float32)

    # Gentle neutral studio headlight so Nano Banana 3 reads folds clearly without harsh shadows.
    ndotl = np.clip(N @ cam_f, 0.0, 1.0)
    shade = (0.72 + 0.28 * ndotl)[:, None]
    vshaded = np.clip(vcol * shade, 0.0, 255.0).astype(np.float32)

    img = np.zeros((tile_size, tile_size, 3), dtype=np.uint8)
    zbuf = np.full((tile_size, tile_size), -1e9, dtype=np.float32)

    # Sort visible faces back-to-front by max Z? No — explicit Z-buffer compare handles overlaps cleanly.
    idxs = np.nonzero(valid)[0]
    min_xc = np.clip(min_x[idxs], 0, tile_size - 1)
    max_xc = np.clip(max_x[idxs], 0, tile_size - 1)
    min_yc = np.clip(min_y[idxs], 0, tile_size - 1)
    max_yc = np.clip(max_y[idxs], 0, tile_size - 1)

    for k, fi in enumerate(idxs):
        ix0, ix1 = int(min_xc[k]), int(max_xc[k])
        iy0, iy1 = int(min_yc[k]), int(max_yc[k])
        ax, ay = float(x0[fi]), float(y0[fi])
        bx, by = float(x1[fi]), float(y1[fi])
        cx, cy = float(x2[fi]), float(y2[fi])
        inv_a = 1.0 / float(area[fi])

        if ix0 == ix1 and iy0 == iy1:
            z_mid = float((z0[fi] + z1[fi] + z2[fi]) / 3.0)
            if z_mid > zbuf[iy0, ix0]:
                zbuf[iy0, ix0] = z_mid
                c_mid = (vshaded[F[fi, 0]] + vshaded[F[fi, 1]] + vshaded[F[fi, 2]]) / 3.0
                img[iy0, ix0] = c_mid.astype(np.uint8)
            continue

        xs = np.arange(ix0, ix1 + 1, dtype=np.float32)[None, :] + 0.5
        ys = np.arange(iy0, iy1 + 1, dtype=np.float32)[:, None] + 0.5
        w0 = ((bx - xs) * (cy - ys) - (cx - xs) * (by - ys)) * inv_a
        w1 = ((cx - xs) * (ay - ys) - (ax - xs) * (cy - ys)) * inv_a
        w2 = 1.0 - w0 - w1
        inside = (w0 >= -1e-4) & (w1 >= -1e-4) & (w2 >= -1e-4)
        if not inside.any():
            continue
        z_interp = w0 * float(z0[fi]) + w1 * float(z1[fi]) + w2 * float(z2[fi])
        sub_z = zbuf[iy0 : iy1 + 1, ix0 : ix1 + 1]
        hit = inside & (z_interp > sub_z)
        if not hit.any():
            continue
        sub_z[hit] = z_interp[hit]
        c0, c1, c2 = vshaded[F[fi, 0]], vshaded[F[fi, 1]], vshaded[F[fi, 2]]
        col = (
            w0[hit, None] * c0
            + w1[hit, None] * c1
            + w2[hit, None] * c2
        )
        sub_img = img[iy0 : iy1 + 1, ix0 : ix1 + 1]
        sub_img[hit] = np.clip(col, 0, 255).astype(np.uint8)

    return img, zbuf


def render_turnaround_sheet(mesh: dict, tile_size: int = 512) -> tuple[Image.Image, list[OrthoCamera], list[np.ndarray]]:
    """Render all 6 orthographic views into a single 3x2 turnaround PNG sheet."""
    cams = build_turnaround_cameras(mesh["positions"])
    sheet = Image.new("RGB", (tile_size * 3, tile_size * 2), (0, 0, 0))
    zbufs: list[np.ndarray] = []
    for idx, cam in enumerate(cams):
        rgb, zb = render_ortho_view(
            mesh["positions"], mesh["normals"], mesh["uvs"], mesh["faces"], mesh["albedo_rgb"], cam, tile_size=tile_size
        )
        r, c = divmod(idx, 3)
        sheet.paste(Image.fromarray(rgb, mode="RGB"), (c * tile_size, r * tile_size))
        zbufs.append(zb)
    return sheet, cams, zbufs


def build_crew_mask_prompt() -> str:
    hex_rules = "\n".join([
        f"- Background (empty space outside character): {CREW_MASK_PALETTE['background']}",
        f"- Bare human skin (face, neck, forearms, hands, bare chest/legs): {CREW_MASK_PALETTE['skin']}",
        f"- Eyelids and immediate eye socket / orbital rim: {CREW_MASK_PALETTE['eyelid_orbit']}",
        f"- Lips / mouth rim: {CREW_MASK_PALETTE['lips']}",
        f"- Upper garment cloth (shirt, doublet, tunic, blouse, vest, cloak, sleeves): {CREW_MASK_PALETTE['shirt']}",
        f"- Lower garment cloth (trousers, breeches, hose, skirt): {CREW_MASK_PALETTE['trousers']}",
        f"- Leather, belts, pouches, buckles, boots/shoes, hats, metal trim, tattoos/paint: {CREW_MASK_PALETTE['leather_trim']}",
        f"- Painted eyebrows, stubble, or scalp hair on the mesh: {CREW_MASK_PALETTE['hair_brow']}",
    ])
    return (
        "Generate an EXACT pixel-aligned flat semantic ID segmentation mask sheet matching the input 3x2 "
        "orthographic character turnaround grid (6 panels: front, back, left, right, face closeup, top). "
        "Preserve exact silhouette, framing, and panel boundaries with ZERO shading, ZERO gradients, "
        "ZERO outlines, and ZERO anti-aliasing. Keep labels strictly consistent across all 6 views. "
        "Paint every pixel using ONLY these exact flat hex colors:\n" + hex_rules
    )


def build_cloth_physics_prompt() -> str:
    return (
        "Generate an EXACT pixel-aligned 3-channel technical shader mask sheet matching the input 3x2 "
        "orthographic character turnaround grid, on a pure black (#000000) background:\n"
        "- RED channel (0..255): cloth wind-flutter flexibility weight (255 = loose cloak tails, skirt hems, "
        "ribbons, sashes, sleeves; 0 = rigid skin, torso core, leather boots, buckles, belts).\n"
        "- GREEN channel (0..255): rain water porosity / absorption (220 = woven linen/wool cloth; "
        "90 = bare skin; 40 = oiled leather; 0 = metal buckles or polished surfaces).\n"
        "- BLUE channel (0..255): subtle skin T-zone / lip / wet-eye oiliness weight (220 = forehead/nose/lips/eyes; "
        "80 = cheeks/hands; 0 = cloth/leather/metal).\n"
        "Preserve exact framing across all 6 panels with no borders or labels."
    )


def backproject_sheet_to_vertices(
    P: np.ndarray,
    N: np.ndarray,
    F: np.ndarray,
    mask_sheet: Image.Image,
    cams: list[OrthoCamera],
    zbufs: list[np.ndarray],
    *,
    depth_eps: float = 0.03,
    uvs: np.ndarray | None = None,
    eyeball_uv_top: float = 0.775,
) -> dict[str, np.ndarray]:
    """Snap a 3x2 semantic mask sheet to exact palette hexes and back-project onto every vertex.

    Samples each visible front-facing triangle at its interior centroid (avoiding silhouette-rim
    bleeding and background grazing) and accumulates facing- and priority-weighted class votes
    onto its 3 vertices, with BFS mesh-edge propagation for any crevices occluded in all 6 views.
    """
    cells = split_grid_sheet(mask_sheet.convert("RGB"), cols=3, rows=2)
    n_verts = len(P)
    n_classes = len(PALETTE_NAMES)
    votes = np.zeros((n_verts, n_classes), dtype=np.float32)

    # Precompute triangle centroids and unit face normals once across all 6 orthographic views.
    v0, v1, v2 = P[F[:, 0]], P[F[:, 1]], P[F[:, 2]]
    face_centers = (v0 + v1 + v2) * (1.0 / 3.0)
    raw_fn = np.cross(v1 - v0, v2 - v0)
    fn_len = np.linalg.norm(raw_fn, axis=1, keepdims=True)
    face_normals = raw_fn / np.maximum(fn_len, 1e-8)

    snapped_cells: list[np.ndarray] = []
    for cell, cam, zb in zip(cells, cams, zbufs):
        tile_size = zb.shape[0]
        if cell.size != (tile_size, tile_size):
            cell = cell.resize((tile_size, tile_size), Image.Resampling.NEAREST)
        cls_map, snapped_rgb = snap_palette_hex(np.asarray(cell, dtype=np.uint8), CREW_MASK_PALETTE, median_size=3)
        snapped_cells.append(snapped_rgb)

        sx, sy, sz = project_vertices(face_centers, cam, tile_size)
        ix = np.floor(sx).astype(np.int32)
        iy = np.floor(sy).astype(np.int32)
        in_bounds = (ix >= 0) & (ix < tile_size) & (iy >= 0) & (iy < tile_size)
        facing = face_normals @ np.array(cam.forward, dtype=np.float32)

        fi = np.nonzero(in_bounds & (facing > 0.08))[0]
        if len(fi) == 0:
            continue
        pix_z = zb[iy[fi], ix[fi]]
        visible = (pix_z > -1e8) & (sz[fi] >= (pix_z - float(depth_eps)))
        fi = fi[visible]
        if len(fi) == 0:
            continue

        sampled_cls = cls_map[iy[fi], ix[fi]]
        # Ignore background votes (index 0) so silhouette grazing never paints background onto skin/cloth.
        fg = sampled_cls > 0
        fi = fi[fg]
        sampled_cls = sampled_cls[fg]
        w = (facing[fi] ** 1.5) * float(cam.priority)
        for corner in range(3):
            np.add.at(votes, (F[fi, corner], sampled_cls), w)

    # Propagate labels across mesh edges to any vertices occluded in all 6 cameras.
    seen = votes.sum(axis=1) > 0.0
    class_idx = np.argmax(votes, axis=1).astype(np.uint8)
    if not seen.all() and seen.any():
        adj: list[list[int]] = [[] for _ in range(n_verts)]
        for a, b, c in F:
            ia, ib, ic = int(a), int(b), int(c)
            adj[ia].extend((ib, ic))
            adj[ib].extend((ia, ic))
            adj[ic].extend((ia, ib))
        q = deque(int(v) for v in np.nonzero(seen)[0])
        visited = seen.copy()
        while q:
            u = q.popleft()
            lbl = class_idx[u]
            for nb in adj[u]:
                if not visited[nb]:
                    visited[nb] = True
                    class_idx[nb] = lbl
                    q.append(nb)

    lookup = np.array([CLASS_TO_REGION[name] for name in PALETTE_NAMES], dtype=np.uint8)
    regions = lookup[class_idx]
    # Hard architectural guard: physical 3D eyeball vertices in the reserved UV strip
    # (`UV.y >= 0.775`, per `scripts/add-crew-eyeballs.py`) MUST stay PAINT (0) so the sclera/iris/pupil
    # are never overwritten by SKIN tinting.
    eyeball_count = 0
    if uvs is not None and len(uvs) == len(regions):
        eye_mask = uvs[:, 1] >= float(eyeball_uv_top)
        eyeball_count = int(eye_mask.sum())
        if eyeball_count > 0:
            regions[eye_mask] = PAINT
    return {
        "regions": regions,
        "class_idx": class_idx,
        "orbit_mask": (class_idx == PALETTE_NAMES.index("eyelid_orbit")).astype(np.uint8),
        "lips_mask": (class_idx == PALETTE_NAMES.index("lips")).astype(np.uint8),
        "leather_trim_mask": (class_idx == PALETTE_NAMES.index("leather_trim")).astype(np.uint8),
        "eyeball_verts_preserved": np.array([eyeball_count], dtype=np.int32),
        "seen_ratio": np.array([float(seen.mean())], dtype=np.float32),
        "snapped_cells": snapped_cells,
    }


def write_glb_regions(glb_path: Path, regions: np.ndarray) -> None:
    """Write `_REGION` labels in-place inside a Waterworld `body.glb` (matching `crew_regions.py`)."""
    mesh = read_glb_mesh(glb_path)
    if mesh["region_info"] is None:
        raise RuntimeError(f"{glb_path} has no _REGION attribute to overwrite")
    old, offset = mesh["region_info"]
    if len(old) != len(regions):
        raise ValueError(f"Vertex count mismatch: glb={len(old)} vs regions={len(regions)}")
    out = np.zeros_like(old)
    out[:, 0] = regions.astype(np.uint8)
    with open(glb_path, "r+b") as f:
        f.seek(offset)
        f.write(out.astype(np.uint8).tobytes())


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("glb", type=Path, help="Path to dressed crew/wardrobe body.glb")
    ap.add_argument("--out", type=Path, required=True, help="Output directory for turnaround sheet, masks & labels")
    ap.add_argument("--tile-size", type=int, default=512, help="Per-view orthographic tile size (default: 512)")
    ap.add_argument("--model", default=DEFAULT_MODEL, help=f"Gemini model ID (default: {DEFAULT_MODEL})")
    ap.add_argument("--backend", default="auto", choices=("auto", "sdk", "rest", "cli"))
    ap.add_argument("--dry-run", action="store_true", help="Render turnaround and print request payload without calling API")
    ap.add_argument("--from-sheet", type=Path, default=None, help="Replay an existing 3x2 semantic mask PNG instead of calling API")
    ap.add_argument("--cloth-masks", action="store_true", help="Also request a 3-channel wind-flutter / porosity / oiliness sheet")
    ap.add_argument("--write", action="store_true", help="Write projected _REGION labels directly into body.glb")
    args = ap.parse_args(argv)

    args.out.mkdir(parents=True, exist_ok=True)
    mesh = read_glb_mesh(args.glb)
    sheet, cams, zbufs = render_turnaround_sheet(mesh, tile_size=args.tile_size)
    turnaround_path = args.out / "turnaround_6view.png"
    sheet.save(turnaround_path, format="PNG")

    req = NanoBananaRequest(
        prompt=build_crew_mask_prompt(),
        input_paths=(turnaround_path,),
        model=args.model,
        aspect_ratio="3:2",
        image_size="2K",
        thinking_level="high",
    )
    mask_sheet_path = args.out / "semantic_mask_sheet.png"
    res = run_nano_banana(req, mask_sheet_path, backend=args.backend, dry_run=args.dry_run, from_image=args.from_sheet)

    if args.cloth_masks:
        cloth_req = NanoBananaRequest(
            prompt=build_cloth_physics_prompt(),
            input_paths=(turnaround_path,),
            model=args.model,
            aspect_ratio="3:2",
            image_size="2K",
            thinking_level="high",
        )
        res["clothMasks"] = run_nano_banana(
            cloth_req, args.out / "cloth_physics_sheet.png", backend=args.backend, dry_run=args.dry_run
        )

    if res["status"] == "dry_run":
        print(json.dumps(res, indent=2))
        return 0

    proj = backproject_sheet_to_vertices(
        mesh["positions"], mesh["normals"], mesh["faces"], Image.open(mask_sheet_path), cams, zbufs, uvs=mesh["uvs"]
    )
    np.save(args.out / "regions.npy", proj["regions"])
    np.savez_compressed(
        args.out / "submasks.npz",
        regions=proj["regions"],
        class_idx=proj["class_idx"],
        orbit_mask=proj["orbit_mask"],
        lips_mask=proj["lips_mask"],
        leather_trim_mask=proj["leather_trim_mask"],
    )
    if args.write:
        write_glb_regions(args.glb, proj["regions"])

    shares = {
        name: round(float((proj["regions"] == i).mean()) * 100.0, 2)
        for i, name in enumerate(("paint", "shirt", "trousers", "skin", "hair"))
    }
    summary = {
        "glb": str(args.glb),
        "vertices": len(mesh["positions"]),
        "seenRatio": round(float(proj["seen_ratio"][0]), 4),
        "regionSharesPct": shares,
        "orbitVerts": int(proj["orbit_mask"].sum()),
        "lipVerts": int(proj["lips_mask"].sum()),
        "wroteGlb": bool(args.write),
        "provenance": res,
    }
    (args.out / "summary.json").write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(summary, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
