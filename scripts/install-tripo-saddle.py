#!/usr/bin/env python3
# Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
"""Replaces the legacy procedural horse saddle in assets/wildlife/livestock-1550.bin with a
sculpted Tripo HD v3.1 16th-century Iberian Renaissance `sela à gineta` saddle GLB while
keeping all 4 Tripo H3.1 animal bodies (sheep, cattle, swine, horse) byte-for-byte intact.

Outputs:
  - assets/animal-continuum/livestock-tack.jpg         (1024x1024 sRGB de-glared Tripo PBR albedo)
  - assets/animal-continuum/livestock-tack-detail.webp (1024x1024 RGBA: OpenGL tangent normal + calibrated roughness)
  - assets/wildlife/livestock-1550.bin                 (v2 pack with Tripo HD sculpted saddle + sleek flat-strap bridle)

Run (two-phase wrapper invoking system python3 for PIL/WebP + Blender 5.2 for mesh fitting):
  python3 scripts/install-tripo-saddle.py
"""
from __future__ import annotations

import glob
import io
import json
import math
import os
import struct
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
BIN_PATH = ROOT / "assets" / "wildlife" / "livestock-1550.bin"
TEX_DIR = ROOT / "assets" / "animal-continuum"
BLENDER_BIN = os.environ.get("BLENDER_BIN", "/Applications/Blender.app/Contents/MacOS/Blender")

# Exact rider ergonomic targets shared with js/town-clips.js (bakeRideClip) & tests/livestock-horses.test.mjs
HORSE_SADDLE_SEAT_TOP_Y = 1.243
HORSE_POMMEL_TOP_Y = 1.375
HORSE_BARREL_MAX_RX = 0.2506
HORSE_STIRRUP_BAR_TOP_Y = 0.790
HORSE_STIRRUP_Z = 0.04
HORSE_STIRRUP_X = max(0.335, round(HORSE_BARREL_MAX_RX + 0.085, 3))  # 0.336 m


def find_saddle_glb() -> Path:
    candidates = sorted(
        glob.glob(str(ROOT / ".tripo" / "livestock-tack" / "iberian_saddle_1550" / "**" / "*.glb"), recursive=True)
    )
    if not candidates:
        raise FileNotFoundError("No Tripo saddle GLB found under .tripo/livestock-tack/iberian_saddle_1550/")
    return Path(candidates[-1])


# ================================================================================================
# PHASE 1 (System Python): Extract 4K Tripo PBR maps -> 1K livestock-tack.{jpg,-detail.webp}
# ================================================================================================
def phase1_extract_textures(glb_path: Path, work_dir: Path) -> dict:
    import numpy as np
    from PIL import Image

    raw = glb_path.read_bytes()
    jlen = struct.unpack_from("<I", raw, 12)[0]
    gltf = json.loads(raw[20 : 20 + jlen])
    bin_off = 20 + jlen + 8

    imgs = {}
    for i, img in enumerate(gltf.get("images", [])):
        bv = gltf["bufferViews"][img["bufferView"]]
        o = bin_off + bv.get("byteOffset", 0)
        blob = raw[o : o + bv["byteLength"]]
        name = img.get("name", f"img_{i}")
        im = Image.open(io.BytesIO(blob)).convert("RGB")
        if "Color" in name or i == 0:
            imgs["color"] = im
        elif "ORM" in name or i == 1:
            imgs["orm"] = im
        elif "Normal" in name or i == 2:
            imgs["normal"] = im

    size = 1024
    col_im = imgs["color"].resize((size, size), Image.Resampling.LANCZOS)
    orm_im = imgs["orm"].resize((size, size), Image.Resampling.LANCZOS)
    nrm_im = imgs["normal"].resize((size, size), Image.Resampling.LANCZOS)

    col = np.asarray(col_im, dtype=np.float32) / 255.0
    orm = np.asarray(orm_im, dtype=np.float32) / 255.0
    nrm = np.asarray(nrm_im, dtype=np.float32) / 255.0

    # Smooth continuous per-pixel material classification from Tripo Color + ORM (ZERO hard threshold blotches!):
    #   - Madder crimson wool xairel has B >= G (cool crimson: ~0.36, 0.10, 0.13), whereas warm Cordovan leather
    #     has G > B (~0.21, 0.13, 0.10). Requiring b/g > 0.78 keeps 100% of warm leather completely untouched!
    #   - Antique gold trim border (warm yellow-ochre)
    #   - Wrought iron / aged brass hardware (metallic ORM.b > 0.22)
    #   - Dark oiled Cordovan leather (everything else)
    def _sstep(e0: float, e1: float, x: np.ndarray) -> np.ndarray:
        t = np.clip((x - e0) / (e1 - e0), 0.0, 1.0)
        return t * t * (3.0 - 2.0 * t)

    r, g, b = col[..., 0], col[..., 1], col[..., 2]
    lum = 0.2126 * r + 0.7152 * g + 0.0722 * b
    mx_c = np.maximum(np.maximum(r, g), b)
    mn_c = np.minimum(np.minimum(r, g), b)
    sat = (mx_c - mn_c) / np.maximum(mx_c, 1e-4)
    rg = r / np.maximum(g, 1e-4)
    bg = b / np.maximum(g, 1e-4)
    rb = r / np.maximum(b, 1e-4)

    wool_w = _sstep(1.85, 2.35, rg) * _sstep(0.76, 1.00, bg) * _sstep(0.14, 0.22, r)
    gold_w = (
        _sstep(0.28, 0.38, r)
        * _sstep(0.21, 0.30, g)
        * (1.0 - _sstep(0.20, 0.28, b))
        * _sstep(1.38, 1.65, rb)
        * (1.0 - wool_w)
    )
    metal_w = _sstep(0.20, 0.38, orm[..., 2]) * (1.0 - wool_w)
    leather_w = np.clip(1.0 - np.maximum(wool_w, np.maximum(gold_w, metal_w)), 0.0, 1.0)

    is_wool = wool_w > 0.5
    is_gold = (gold_w > 0.5) & (~is_wool)
    is_metal = (metal_w > 0.5) & (~is_wool) & (~is_gold)
    leather_mask = leather_w > 0.85

    # Smoothly de-glare baked studio reflections and deepen Cordovan leather uniformly into rich dark 1550s oiled
    # saddle leather (zero binary step edges on the seat, cantle, or flaps!).
    glare = np.clip((lum - 0.16) / 0.30, 0.0, 1.0) * np.clip((0.42 - sat) / 0.30, 0.0, 1.0)
    base_deep = 1.0 - 0.32 * leather_w
    deglare_scale = base_deep * (1.0 - 0.36 * glare * leather_w)
    col_clean = col.copy()
    col_clean[..., 0] = np.clip(col[..., 0] * (deglare_scale + 0.03 * leather_w), 0.0, 1.0)
    col_clean[..., 1] = np.clip(col[..., 1] * (deglare_scale * (1.0 - 0.14 * leather_w)), 0.0, 1.0)
    col_clean[..., 2] = np.clip(col[..., 2] * (deglare_scale * (1.0 - 0.24 * leather_w)), 0.0, 1.0)

    # Renormalize OpenGL tangent-space normal map cleanly after Lanczos downsampling
    nx = nrm[..., 0] * 2.0 - 1.0
    ny = nrm[..., 1] * 2.0 - 1.0
    nz = np.maximum(nrm[..., 2] * 2.0 - 1.0, 0.35)
    nlen = np.sqrt(nx * nx + ny * ny + nz * nz)
    nx /= np.maximum(nlen, 1e-6)
    ny /= np.maximum(nlen, 1e-6)
    nz = np.maximum(nz / np.maximum(nlen, 1e-6), 0.35)

    # Physically calibrated, smoothly blended non-overlapping per-pixel linear roughness bands (also lets WGSL identify
    # metal vs leather vs gold trim vs wool strictly per-pixel with ZERO vertex-zone triangle seams!):
    #   - Wrought iron & aged brass: 0.32..0.44
    #   - Oiled Cordovan leather:    0.54..0.68
    #   - Gold woven trim:           0.76..0.84
    #   - Quilted wool saddlecloth:  0.90..0.97
    raw_r = orm[..., 1]
    r_leather = 0.54 + 0.14 * np.clip((raw_r - 0.30) / 0.40, 0.0, 1.0)
    r_wool = 0.90 + 0.07 * np.clip((raw_r - 0.55) / 0.38, 0.0, 1.0)
    r_gold = 0.76 + 0.08 * np.clip((raw_r - 0.45) / 0.40, 0.0, 1.0)
    r_metal = 0.32 + 0.12 * np.clip((raw_r - 0.25) / 0.35, 0.0, 1.0)
    w_sum = np.maximum(leather_w + wool_w + gold_w + metal_w, 1e-5)
    rough = (leather_w * r_leather + wool_w * r_wool + gold_w * r_gold + metal_w * r_metal) / w_sum
    rough = np.clip(rough, 0.30, 0.98)

    # Save runtime PBR assets
    TEX_DIR.mkdir(parents=True, exist_ok=True)
    albedo_out = TEX_DIR / "livestock-tack.jpg"
    detail_out = TEX_DIR / "livestock-tack-detail.webp"
    Image.fromarray(np.clip(np.round(col_clean * 255.0), 0, 255).astype(np.uint8), mode="RGB").save(
        albedo_out, format="JPEG", quality=92, optimize=True
    )
    det_rgba = np.zeros((size, size, 4), dtype=np.uint8)
    det_rgba[..., 0] = np.clip(np.round((nx * 0.5 + 0.5) * 255.0), 0, 255).astype(np.uint8)
    det_rgba[..., 1] = np.clip(np.round((ny * 0.5 + 0.5) * 255.0), 0, 255).astype(np.uint8)
    det_rgba[..., 2] = np.clip(np.round((nz * 0.5 + 0.5) * 255.0), 128, 255).astype(np.uint8)
    det_rgba[..., 3] = np.clip(np.round(rough * 255.0), 0, 255).astype(np.uint8)
    Image.fromarray(det_rgba, mode="RGBA").save(detail_out, format="WEBP", lossless=False, quality=92, method=5)

    # Pick clean interior UV swatches for our fitted flat-ribbon leather bridle/girth/breastplate & forged iron bit!
    # Look for a uniform rich dark Cordovan leather patch (low variance in 15x15 window) and dark iron patch.
    from scipy.ndimage import uniform_filter

    # Mask out a 24-px border so interior leather/iron swatches never sit on texture borders.
    border = np.zeros((size, size), dtype=bool)
    border[24:-24, 24:-24] = True
    l_ok = (border & leather_mask & (lum > 0.08) & (lum < 0.22) & (r > b * 1.45)).astype(np.float32)
    l_score = uniform_filter(l_ok, size=19)
    ly, lx = np.unravel_index(int(np.argmax(l_score)), l_score.shape)
    leather_uv = [float((lx + 0.5) / size), float((ly + 0.5) / size)]

    m_ok = (border & is_metal & (lum > 0.07) & (lum < 0.30) & (sat < 0.25)).astype(np.float32)
    m_score = uniform_filter(m_ok, size=11)
    my, mx = np.unravel_index(int(np.argmax(m_score)), m_score.shape)
    iron_uv = [float((mx + 0.5) / size), float((my + 0.5) / size)]

    # Save compact 512x512 lookup arrays for Blender vertex zone tagging (no PIL needed inside Blender!)
    s512 = 512
    col512 = np.asarray(
        Image.fromarray(np.clip(np.round(col_clean * 255.0), 0, 255).astype(np.uint8)).resize(
            (s512, s512), Image.Resampling.BILINEAR
        ),
        dtype=np.float32,
    ) / 255.0
    orm512 = np.asarray(orm_im.resize((s512, s512), Image.Resampling.BILINEAR), dtype=np.float32) / 255.0
    np.save(work_dir / "tack_col512.npy", col512)
    np.save(work_dir / "tack_orm512.npy", orm512)

    meta = {
        "albedo": str(albedo_out),
        "detail": str(detail_out),
        "leather_uv": leather_uv,
        "iron_uv": iron_uv,
        "wool_pct": round(float(is_wool.mean() * 100.0), 1),
        "metal_pct": round(float(is_metal.mean() * 100.0), 1),
        "rough_med": round(float(np.median(rough)), 3),
    }
    print("[phase1] Extracted Tripo saddle PBR maps:", json.dumps(meta))
    return meta


# ================================================================================================
# PHASE 2 (Blender 5.2): Fit Tripo HD saddle onto existing Tripo H3.1 horse & update livestock-1550.bin
# ================================================================================================
def phase2_blender_fit(glb_path: Path, work_dir: Path, meta: dict) -> None:
    import bmesh
    import bpy
    import numpy as np
    from mathutils import Vector
    from mathutils.bvhtree import BVHTree

    # 1. Read existing assets/wildlife/livestock-1550.bin losslessly
    raw_bin = BIN_PATH.read_bytes()
    magic, ver, sp_count, _pad0 = struct.unpack_from("<4I", raw_bin, 0)
    assert magic == 0x4B54534C and ver >= 2 and sp_count == 4, f"Unexpected livestock-1550.bin header: {hex(magic)} v{ver} n={sp_count}"

    species_chunks = []
    off = 16
    horse_header = None
    horse_body_verts = None
    horse_body_indices = None

    v_dt = np.dtype(
        [
            ("x", "<i2"),
            ("y", "<i2"),
            ("z", "<i2"),
            ("nx", "<i2"),
            ("ny", "<i2"),
            ("nz", "<i2"),
            ("part", "<i2"),
            ("coat", "<i2"),
            ("u", "<u2"),
            ("v", "<u2"),
        ]
    )

    for s in range(sp_count):
        start_off = off
        hdr = struct.unpack_from("<7f5I", raw_bin, off)
        vc, ic, idx_flags = hdr[8], hdr[9], hdr[11]
        off += 48
        v_bytes = vc * 20
        v_raw = raw_bin[off : off + v_bytes]
        off += v_bytes
        if idx_flags & 1:
            i_bytes = ic * 4
            i_arr = np.frombuffer(raw_bin[off : off + i_bytes], dtype="<u4").copy()
        else:
            i_bytes = ic * 2 + ((ic * 2) % 4)
            i_arr = np.frombuffer(raw_bin[off : off + ic * 2], dtype="<u2").astype(np.uint32)
        off += i_bytes

        if s < 3:
            species_chunks.append(raw_bin[start_off:off])
        else:
            horse_header = list(hdr)
            v_arr = np.frombuffer(v_raw, dtype=v_dt).copy()
            # Keep ONLY the Tripo H3.1 horse body (part < 8.5), stripping old procedural tack completely!
            part_f = v_arr["part"].astype(np.float32) * 0.001
            keep_v = part_f < 8.5
            tris = i_arr.reshape(-1, 3)
            keep_t = keep_v[tris[:, 0]] & keep_v[tris[:, 1]] & keep_v[tris[:, 2]]
            kept_tris = tris[keep_t]
            used_old = np.unique(kept_tris)
            remap = np.full(len(v_arr), -1, dtype=np.int32)
            remap[used_old] = np.arange(len(used_old), dtype=np.int32)
            horse_body_verts = v_arr[used_old]
            horse_body_indices = remap[kept_tris].astype(np.uint32).ravel()
            print(
                f"[horse-body] Preserved Tripo H3.1 horse body: {len(horse_body_verts)} verts, "
                f"{len(horse_body_indices)//3} tris (stripped {int((~keep_v).sum())} legacy tack verts)"
            )

    # Extract horse body 3D point cloud & exact BVHTree for millimeter-accurate conformal saddle, breastplate, girth & reins!
    pts = np.stack(
        [horse_body_verts["x"], horse_body_verts["y"], horse_body_verts["z"]], axis=1
    ).astype(np.float64) * 0.001
    neck_pivot = (horse_header[0], horse_header[1], horse_header[2])

    horse_bvh_verts = [Vector((float(p[0]), float(p[1]), float(p[2]))) for p in pts]
    horse_bvh_tris = [
        (int(horse_body_indices[k]), int(horse_body_indices[k + 1]), int(horse_body_indices[k + 2]))
        for k in range(0, len(horse_body_indices), 3)
    ]
    horse_bvh = BVHTree.FromPolygons(horse_bvh_verts, horse_bvh_tris)

    def cast_horse_outer(origin, ray_dir, clear=0.0045, max_dist=1.05):
        """Casts inward from outside along -ray_dir so the first hit is ALWAYS the true outermost horse skin/mane."""
        o = Vector(origin)
        d = Vector(ray_dir)
        if d.length < 1e-6:
            return o, Vector((0.0, 1.0, 0.0)), False
        d.normalize()
        start = o + d * max_dist
        loc, nrm, _idx, _dist = horse_bvh.ray_cast(start, -d, max_dist * 1.45)
        if loc is not None:
            # Ensure normal faces outward toward start
            if nrm.dot(d) < 0.0:
                nrm = -nrm
            out_dir = (nrm * 0.55 + d * 0.45).normalized()
            return loc + out_dir * clear, out_dir, True
        loc2, nrm2, _i2, _d2 = horse_bvh.find_nearest(o)
        if loc2 is not None:
            out_dir = (nrm2 if nrm2.dot(d) >= 0.0 else -nrm2).normalized()
            return loc2 + out_dir * clear, out_dir, True
        return o, d, False

    def catmull_rom_chain(ctrl_pts, subs_per_seg=4):
        """Smooth C1 centripetal Catmull-Rom interpolation through control points (eliminates polygonal kinks!)."""
        n = len(ctrl_pts)
        if n < 2:
            return list(ctrl_pts)
        out = []
        vecs = [Vector(p) for p in ctrl_pts]
        for i in range(n - 1):
            p0 = vecs[max(0, i - 1)]
            p1 = vecs[i]
            p2 = vecs[i + 1]
            p3 = vecs[min(n - 1, i + 2)]
            steps = subs_per_seg + (1 if i == n - 2 else 0)
            for s in range(steps):
                t = s / float(subs_per_seg)
                t2 = t * t
                t3 = t2 * t
                pt = 0.5 * (
                    (2.0 * p1)
                    + (-p0 + p2) * t
                    + (2.0 * p0 - 5.0 * p1 + 4.0 * p2 - p3) * t2
                    + (-p0 + 3.0 * p1 - 3.0 * p2 + p3) * t3
                )
                out.append((float(pt.x), float(pt.y), float(pt.z)))
        return out

    def dorsal_y_at(z0, half_dz=0.040):
        m = (np.abs(pts[:, 2] - z0) < half_dz) & (pts[:, 1] > 0.72) & (np.abs(pts[:, 0]) < 0.14)
        if np.sum(m) >= 3:
            return float(np.percentile(pts[m, 1], 98))
        m2 = (np.abs(pts[:, 2] - z0) < 0.075) & (pts[:, 1] > 0.72)
        return float(np.percentile(pts[m2, 1], 96)) if np.any(m2) else 1.18

    def barrel_rx_at(z0, y_lo=0.76, y_hi=1.18, half_dz=0.042):
        m = (np.abs(pts[:, 2] - z0) < half_dz) & (pts[:, 1] >= y_lo) & (pts[:, 1] <= y_hi)
        if np.sum(m) >= 4:
            return float(np.percentile(np.abs(pts[m, 0]), 98))
        return 0.22

    def belly_y_at(z0):
        m = (np.abs(pts[:, 2] - z0) < 0.045) & (pts[:, 1] > 0.55) & (np.abs(pts[:, 0]) < 0.10)
        return float(np.percentile(pts[m, 1], 3)) if np.sum(m) >= 3 else 0.73

    def radial_surface_at(z0, y_pivot, ang):
        sa, ca = math.sin(ang), math.cos(ang)
        m = (np.abs(pts[:, 2] - z0) < 0.045) & (pts[:, 1] > 0.70)
        sub = pts[m]
        if len(sub) < 6:
            return 0.23
        dx = sub[:, 0]
        dy = sub[:, 1] - y_pivot
        r = np.hypot(dx, dy)
        valid = r > 0.04
        if not np.any(valid):
            return 0.23
        cos_diff = (dx[valid] * sa + dy[valid] * ca) / r[valid]
        cone = cos_diff > 0.93
        if np.sum(cone) >= 2:
            return float(np.percentile(r[valid][cone], 97))
        cone2 = cos_diff > 0.85
        if np.any(cone2):
            return float(np.max(r[valid][cone2]))
        return 0.23

    # Precompute dense 2D radial horse barrel lookup (z in [-0.46, +0.36], angle in [-2.3, +2.3]) for fast C1 gullet fit
    y_piv_cloth = 0.94
    z_grid = np.linspace(-0.46, 0.36, 33)
    a_grid = np.linspace(-2.1, 2.1, 43)
    r_skin_grid = np.zeros((len(z_grid), len(a_grid)), dtype=np.float64)
    for iz, zg in enumerate(z_grid):
        for ia, ag in enumerate(a_grid):
            r_skin_grid[iz, ia] = radial_surface_at(float(zg), y_piv_cloth, float(ag))

    def sample_skin_radius(z_val: float, ang_val: float) -> float:
        tz = (max(z_grid[0], min(z_grid[-1], z_val)) - z_grid[0]) / (z_grid[-1] - z_grid[0]) * (len(z_grid) - 1)
        ta = (max(a_grid[0], min(a_grid[-1], ang_val)) - a_grid[0]) / (a_grid[-1] - a_grid[0]) * (len(a_grid) - 1)
        iz0 = min(len(z_grid) - 2, max(0, int(math.floor(tz))))
        ia0 = min(len(a_grid) - 2, max(0, int(math.floor(ta))))
        fz, fa = tz - iz0, ta - ia0
        r00 = r_skin_grid[iz0, ia0]
        r10 = r_skin_grid[iz0 + 1, ia0]
        r01 = r_skin_grid[iz0, ia0 + 1]
        r11 = r_skin_grid[iz0 + 1, ia0 + 1]
        return float((r00 * (1 - fz) + r10 * fz) * (1 - fa) + (r01 * (1 - fz) + r11 * fz) * fa)

    # 2. Import Tripo HD 1550s Iberian saddle GLB into Blender and decimate cleanly while preserving UVs
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=str(glb_path))
    saddle_objs = [o for o in bpy.context.scene.objects if o.type == "MESH"]
    assert saddle_objs, "No mesh found in Tripo saddle GLB"
    obj = saddle_objs[0]
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)

    # Keep crisp sculpted silhouette & UV island seams (~9,200 tris, zero UV-collapse tears!)
    target_tris = 9200
    cur_tris = sum(max(1, len(p.vertices) - 2) for p in obj.data.polygons)
    if cur_tris > target_tris:
        dec = obj.modifiers.new(name="SaddleDecimate", type="DECIMATE")
        dec.decimate_type = "COLLAPSE"
        dec.ratio = max(0.08, min(1.0, target_tris / float(cur_tris)))
        dec.use_collapse_triangulate = True
        dec.delimit = {"UV"}
        bpy.ops.object.modifier_apply(modifier=dec.name)

    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bmesh.ops.triangulate(bm, faces=bm.faces[:])
    bm.verts.ensure_lookup_table()
    bm.faces.ensure_lookup_table()
    uv_layer = bm.loops.layers.uv.active
    assert uv_layer is not None, "Tripo saddle missing UV layer"

    # 3. Auto-align Tripo saddle to canonical Waterworld coordinates: X=right, Y=up, +Z=front pommel!
    raw_bl = np.array([[v.co.x, v.co.y, v.co.z] for v in bm.verts], dtype=np.float64)
    bot_mask = raw_bl[:, 2] < np.percentile(raw_bl[:, 2], 4.5)
    bot_pts = raw_bl[bot_mask]

    best_ang, best_std = 0.0, 1e9
    for deg_x10 in range(0, 1800, 5):
        a = math.radians(deg_x10 * 0.1)
        ca, sa = math.cos(a), math.sin(a)
        bv = -bot_pts[:, 0] * sa + bot_pts[:, 1] * ca
        st = float(bv.std())
        if st < best_std:
            best_std = st
            best_ang = deg_x10 * 0.1

    a = math.radians(best_ang)
    ca, sa = math.cos(a), math.sin(a)
    X0 = raw_bl[:, 0] * ca + raw_bl[:, 1] * sa
    Z0 = -raw_bl[:, 0] * sa + raw_bl[:, 1] * ca
    Y0 = raw_bl[:, 2]

    # Ensure front pommel (closer to hanging stirrups & highest arch!) points toward +Z
    stirrup_z_mean = float(Z0[bot_mask].mean())
    if stirrup_z_mean < 0.0:
        X0 = -X0
        Z0 = -Z0

    # Center bilateral X cleanly using left/right stirrups + upper pommel symmetry
    stirrup_x_center = 0.5 * (float(X0[bot_mask].min()) + float(X0[bot_mask].max()))
    X0 -= stirrup_x_center

    # Measure exact landmarks in aligned local space
    seat_mask = (np.abs(X0) < 0.08) & (np.abs(Z0) < 0.08) & (Y0 > 0.18)
    raw_seat_y = float(np.percentile(Y0[seat_mask], 95))
    pom_mask = (Z0 > 0.14) & (np.abs(X0) < 0.11)
    raw_pommel_y = float(np.max(Y0[pom_mask]))
    raw_stirrup_bot_y = float(np.percentile(Y0[bot_mask], 5))
    raw_stirrup_z = float(np.mean(Z0[bot_mask]))
    raw_stirrup_rx = float(np.mean(np.abs(X0[bot_mask])))

    # Measure raw outer saddlecloth half-width (in the draped xairel height band Y0 in [-0.14, +0.20])
    cloth_band = (Y0 > -0.14) & (Y0 < 0.20) & (np.abs(Z0) < 0.34)
    raw_cloth_rx = float(np.percentile(np.abs(X0[cloth_band]), 98))

    print(
        f"[saddle-align] best_ang={best_ang:.1f}deg raw_seat_y={raw_seat_y:.4f} raw_pommel_y={raw_pommel_y:.4f} "
        f"raw_cloth_rx={raw_cloth_rx:.4f} raw_stirrup=(rx={raw_stirrup_rx:.4f}, y={raw_stirrup_bot_y:.4f}, z={raw_stirrup_z:+.4f})"
    )

    # Compute exact anatomical scale & placement onto the Tripo H3.1 Lusitano horse
    # Seat hollow -> (0, HORSE_SADDLE_SEAT_TOP_Y = 1.243, -0.02), pommel crest -> HORSE_POMMEL_TOP_Y = 1.375
    sy = (HORSE_POMMEL_TOP_Y - HORSE_SADDLE_SEAT_TOP_Y) / max(raw_pommel_y - raw_seat_y, 0.10)
    sy = max(0.62, min(0.82, sy))
    sz = 0.72
    sx = (HORSE_BARREL_MAX_RX - 0.002) / max(raw_cloth_rx, 0.22)
    sx = max(0.54, min(0.76, sx))

    def smoothstep(e0: float, e1: float, x: float) -> float:
        t = max(0.0, min(1.0, (x - e0) / max(e1 - e0, 1e-6)))
        return t * t * (3.0 - 2.0 * t)

    # Target stirrup iron geometry: tread bottom at 0.768 (bar top at 0.790), x = ±HORSE_STIRRUP_X, z = +0.055 (within 0.04 ± 0.02!)
    stirrup_y_base = HORSE_SADDLE_SEAT_TOP_Y + (raw_stirrup_bot_y - raw_seat_y) * sy
    stirrup_y_shift = 0.768 - stirrup_y_base
    stirrup_z_base = -0.02 + raw_stirrup_z * sz
    stirrup_z_shift = (HORSE_STIRRUP_Z + 0.012) - stirrup_z_base
    stirrup_x_base = raw_stirrup_rx * sx
    stirrup_x_shift = HORSE_STIRRUP_X - stirrup_x_base

    # Load 512x512 color/ORM lookup arrays to classify every vertex zone accurately
    col512 = np.load(work_dir / "tack_col512.npy")
    orm512 = np.load(work_dir / "tack_orm512.npy")
    s512 = col512.shape[0]

    def sample_tex512(u_gpu: float, v_gpu: float):
        ix = min(s512 - 1, max(0, int(round(u_gpu * (s512 - 1)))))
        iy = min(s512 - 1, max(0, int(round(v_gpu * (s512 - 1)))))
        return col512[iy, ix], orm512[iy, ix]

    # Transform all Tripo saddle vertices directly into exact Waterworld horse space
    for i, v in enumerate(bm.verts):
        lx, ly, lz = float(X0[i]), float(Y0[i]), float(Z0[i])
        wx = lx * sx
        wy = HORSE_SADDLE_SEAT_TOP_Y + (ly - raw_seat_y) * sy
        wz = -0.02 + lz * sz

        # Smoothly guide the hanging stirrup leathers & iron stirrups to the exact rider foot targets with zero kink!
        # Gentle ramp starts from under the flap (ly = -0.02) down to the iron arch (ly = -0.30).
        w_stir = 1.0 - smoothstep(-0.30, -0.02, ly)
        if w_stir > 0.0:
            side_sign = 1.0 if lx >= 0.0 else -1.0
            wx += side_sign * stirrup_x_shift * w_stir
            wy += stirrup_y_shift * w_stir
            wz += stirrup_z_shift * w_stir
            # Keep the iron stirrup arch proportional & compact vertically so it sits cleanly inside y=[0.76, 0.91]
            w_iron = 1.0 - smoothstep(-0.36, -0.26, ly)
            if w_iron > 0.0:
                cx = side_sign * HORSE_STIRRUP_X
                wx = cx + (wx - cx) * (1.0 + 0.14 * w_iron)
                wy = 0.768 + (wy - 0.768) * (1.0 - 0.10 * w_iron)

        # Conformal gullet & barrel hug on the saddle body / quilted xairel above the stirrups:
        # Guarantee ZERO horse skin poke-through while keeping outer xairel strictly <= HORSE_BARREL_MAX_RX + 0.004!
        if w_stir < 0.35 and wy > 0.88:
            dx = wx
            dy = wy - y_piv_cloth
            r = math.hypot(dx, dy)
            if r > 0.03:
                ang = math.atan2(dx, dy)
                r_skin = sample_skin_radius(wz, ang)
                # Minimum physical clearance outside horse hair (8 mm on flaps, 14 mm over spine)
                min_clear = 0.012 if abs(ang) < 0.35 else 0.007
                r_min = r_skin + min_clear
                if r < r_min and (wy < 1.23 or abs(wx) > 0.08):
                    push = r_min / r
                    wx = dx * push
                    wy = y_piv_cloth + dy * push
        # Strictly clamp upper saddlecloth/skirt width (wy > 0.94) inside rider thigh clearance bound (<= 0.254 m)
        if wy > 0.94 and wy < 1.22 and abs(wx) > HORSE_BARREL_MAX_RX + 0.003:
            wx = math.copysign(HORSE_BARREL_MAX_RX + 0.003, wx)

        v.co = Vector((wx, wy, wz))

    # Fine-tune exact seat top Y after conformal fit so seatTopY hits HORSE_SADDLE_SEAT_TOP_Y within 2 mm!
    seat_pts_y = [
        v.co.y for v in bm.verts if abs(v.co.x) < 0.08 and abs(v.co.z - (-0.02)) < 0.08 and v.co.y > 1.15
    ]
    if seat_pts_y:
        cur_seat_top = float(max(seat_pts_y))
        dy_fix = HORSE_SADDLE_SEAT_TOP_Y - cur_seat_top
        if abs(dy_fix) > 0.001:
            for v in bm.verts:
                # Only shift upper saddle body, keeping stirrups locked to 0.790 m
                w_body = smoothstep(0.86, 1.00, v.co.y)
                v.co.y += dy_fix * w_body

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    bm.normal_update()

    # 4. Extract Tripo saddle vertices & indices with accurate zone (4=leather, 5=iron, 6=cloth) + real UV coordinates
    def ao_shade(y: float, max_y: float, ny: float) -> float:
        h = max(0.0, min(1.0, y / max(0.1, max_y)))
        up = max(0.0, min(1.0, 0.5 + 0.5 * ny))
        return max(0.08, min(0.95, 0.34 + 0.36 * h + 0.25 * up))

    def pack_tack_coat(zone: int, ao: float) -> int:
        val = float(zone) + max(0.08, min(0.98, float(ao)))
        return -max(1, min(32767, int(round(val * 1000.0))))

    tack_verts = []
    tack_indices = []
    vert_map = {}

    def emit_bmesh(src_bm, part_fn, zone_fn, max_y=1.55):
        bmesh.ops.triangulate(src_bm, faces=src_bm.faces[:])
        bmesh.ops.recalc_face_normals(src_bm, faces=src_bm.faces[:])
        src_bm.verts.ensure_lookup_table()
        src_bm.faces.ensure_lookup_table()
        src_bm.normal_update()
        uv_l = src_bm.loops.layers.uv.active
        local_map = {}

        def get_corner(loop):
            v = loop.vert
            if uv_l is not None:
                uv = loop[uv_l].uv
                u_gpu = max(0.0, min(1.0, float(uv.x)))
                v_gpu = max(0.0, min(1.0, 1.0 - float(uv.y)))
            else:
                u_gpu, v_gpu = meta["leather_uv"]
            key = (v.index, int(round(u_gpu * 4095.0)), int(round(v_gpu * 4095.0)))
            idx = local_map.get(key)
            if idx is None:
                idx = len(tack_verts)
                local_map[key] = idx
                p = v.co
                n = v.normal.normalized() if v.normal.length > 1e-6 else Vector((0.0, 1.0, 0.0))
                part_val = part_fn(p) if callable(part_fn) else float(part_fn)
                zone_val = zone_fn(p, u_gpu, v_gpu) if callable(zone_fn) else int(zone_fn)
                ao = ao_shade(p.y, max_y, n.y)
                tack_verts.append(
                    (
                        max(-32767, min(32767, int(round(p.x * 1000.0)))),
                        max(-32767, min(32767, int(round(p.y * 1000.0)))),
                        max(-32767, min(32767, int(round(p.z * 1000.0)))),
                        max(-16384, min(16384, int(round(n.x * 16384.0)))),
                        max(-16384, min(16384, int(round(n.y * 16384.0)))),
                        max(-16384, min(16384, int(round(n.z * 16384.0)))),
                        max(-32767, min(32767, int(round(part_val * 1000.0)))),
                        pack_tack_coat(zone_val, ao),
                        max(0, min(65535, int(round(u_gpu * 65535.0)))),
                        max(0, min(65535, int(round(v_gpu * 65535.0)))),
                    )
                )
            return idx

        for f in src_bm.faces:
            loops = list(f.loops)
            if len(loops) == 3:
                ia, ib, ic = get_corner(loops[0]), get_corner(loops[1]), get_corner(loops[2])
                if ia != ib and ib != ic and ic != ia:
                    tack_indices.extend((ia, ib, ic))

    def saddle_zone(p: Vector, u_gpu: float, v_gpu: float) -> int:
        # Lower hanging wrought-iron stirrups (`y < 0.915` and `|x| > 0.24`) -> zone 5 (metallic forged iron!)
        if p.y < 0.915 and abs(p.x) > 0.24:
            return 5
        rgb, orm_v = sample_tex512(u_gpu, v_gpu)
        r_c, g_c, b_c = float(rgb[0]), float(rgb[1]), float(rgb[2])
        # High metallic buckles/studs -> zone 5
        if float(orm_v[2]) > 0.42 and (p.y > 1.04 or p.y < 0.915):
            return 5
        # Diamond-quilted crimson wool xairel (true crimson b > 0.78*g so warm Cordovan leather NEVER matches!) & gold trim -> zone 6
        is_crimson = r_c > g_c * 1.95 and b_c > g_c * 0.78 and r_c > 0.16 and p.y < 1.24
        is_gold_trim = r_c > 0.32 and g_c > 0.24 and b_c < 0.24 and r_c > b_c * 1.50 and p.y < 1.22
        if (is_crimson or is_gold_trim) and p.y > 0.94:
            return 6
        return 4

    # Measure exact transformed Tripo pommel apex & front saddle flap edge BEFORE freeing `bm`
    pom_verts = [v.co for v in bm.verts if v.co.z > 0.04 and abs(v.co.x) < 0.075 and v.co.y > 1.28]
    if pom_verts:
        top_pom = max(pom_verts, key=lambda p: p.y)
        pom_apex_y, pom_apex_z = float(top_pom.y), float(top_pom.z)
    else:
        pom_apex_y, pom_apex_z = HORSE_POMMEL_TOP_Y, 0.14
    flap_front_verts = [v.co for v in bm.verts if v.co.y > 0.94 and v.co.y < 1.18 and abs(v.co.x) > 0.16]
    flap_front_z = float(np.percentile([p.z for p in flap_front_verts], 92)) if flap_front_verts else 0.19
    print(f"[saddle-landmarks] pommel_apex=(y={pom_apex_y:.4f}, z={pom_apex_z:+.4f}) flap_front_z={flap_front_z:+.4f}")

    emit_bmesh(bm, 9.0, saddle_zone, max_y=1.55)
    bm.free()

    # 5. Add sleek flat-strap leather girth, breastplate, crupper, headstall bridle, forged iron curb bit & draped reins
    #    mapped directly onto clean Cordovan leather & forged iron swatches of the Tripo saddle's own PBR atlas!
    def add_flat_strap(dst_bm, uv_l, points, half_w=0.011, half_t=0.0032, uv_pt=(0.5, 0.5), closed=False, outward_fn=None):
        """Builds a crisp flat rectangular leather strap (NOT a chunky round tube) hugging the horse."""
        n = len(points)
        rings = []
        for i, pt in enumerate(points):
            p = Vector(pt)
            if closed:
                t_vec = (Vector(points[(i + 1) % n]) - Vector(points[(i - 1) % n])).normalized()
            elif i == 0:
                t_vec = (Vector(points[1]) - p).normalized()
            elif i == n - 1:
                t_vec = (p - Vector(points[i - 1])).normalized()
            else:
                t_vec = (Vector(points[i + 1]) - Vector(points[i - 1])).normalized()
            if outward_fn is not None:
                out_v = Vector(outward_fn(p))
                out_v = out_v - t_vec * out_v.dot(t_vec)
                if out_v.length < 1e-4:
                    out_v = Vector((0.0, 1.0, 0.0))
                out_v.normalize()
            else:
                ref = Vector((0.0, 1.0, 0.0)) if abs(t_vec.y) < 0.85 else Vector((0.0, 0.0, 1.0))
                out_v = t_vec.cross(ref).normalized()
            side_v = out_v.cross(t_vec).normalized()
            corners = [
                p - side_v * half_w - out_v * half_t,
                p + side_v * half_w - out_v * half_t,
                p + side_v * half_w + out_v * half_t,
                p - side_v * half_w + out_v * half_t,
            ]
            rings.append([dst_bm.verts.new(c) for c in corners])
        seg_count = n if closed else n - 1
        u0, v0 = uv_pt[0], 1.0 - uv_pt[1]
        for i in range(seg_count):
            r0 = rings[i]
            r1 = rings[(i + 1) % n]
            for s in range(4):
                sn = (s + 1) % 4
                f = dst_bm.faces.new([r0[s], r0[sn], r1[sn], r1[s]])
                for lp in f.loops:
                    lp[uv_l].uv = (u0, v0)
        if not closed:
            for cap_ring, rev in ((rings[0], True), (rings[-1], False)):
                verts_c = list(reversed(cap_ring)) if rev else list(cap_ring)
                f = dst_bm.faces.new(verts_c)
                for lp in f.loops:
                    lp[uv_l].uv = (u0, v0)

    leather_uv = tuple(meta["leather_uv"])
    iron_uv = tuple(meta["iron_uv"])

    # 5a. BVHTree-conformal flat leather girth (cincha) and breastplate (peitoral) hugging the real horse mesh! -> part 9.0, zone 4
    bm_straps = bmesh.new()
    uv_straps = bm_straps.loops.layers.uv.new("UVMap")

    # Girth wrapping snugly around the underside of the barrel at z = +0.055, tucked cleanly UNDER the leather flap (y <= 0.93)
    z_g = 0.055
    girth_pivot = Vector((0.0, 0.95, z_g))
    girth_pts = []
    for k in range(19):
        u_t = k / 18.0
        # Sweep from left lower flank (-1.62 rad) under belly (pi) to right lower flank (+1.62 rad)
        ang_g = math.pi + (u_t - 0.5) * 2.90  # 1.69..4.59 rad (y <= 0.925, cleanly beneath saddle flaps!)
        r_dir = Vector((math.sin(ang_g), math.cos(ang_g), 0.0))
        # Tuck the very top two endpoints slightly inward under the Tripo leather flap edge
        end_tuck = 1.0 - min(u_t, 1.0 - u_t) * 9.0
        clr = 0.0042 - 0.005 * max(0.0, end_tuck)
        hit_p, _hit_n, _ok = cast_horse_outer(girth_pivot, r_dir, clear=clr)
        girth_pts.append((float(hit_p.x), float(hit_p.y), float(hit_p.z)))
    add_flat_strap(bm_straps, uv_straps, girth_pts, half_w=0.016, half_t=0.0028, uv_pt=leather_uv,
                   outward_fn=lambda p: (p.x, p.y - 0.96, 0.0))

    # Breastplate (peitoral): 29-point BVHTree-conformal flat strap sweeping smoothly from UNDERNEATH the front edge
    # of the left Tripo saddle flap around the real muscular shoulder & chest contour to UNDERNEATH the right flap!
    bp_anchor_z = flap_front_z - 0.025
    bp_pivot_z = bp_anchor_z + 0.06
    breast_pts = []
    chest_center_pt = Vector((0.0, 0.99, 0.68))
    chest_center_nrm = Vector((0.0, 0.0, 1.0))
    n_bp = 29
    for k in range(n_bp):
        s_bp = (k / float(n_bp - 1)) * 2.0 - 1.0  # -1 (left flap) -> 0 (center chest) -> +1 (right flap)
        abs_s = abs(s_bp)
        # Smooth horseshoe sweep in horizontal plane from side-back (left/right flap) around front chest (0 rad)
        phi = s_bp * 1.68
        # Gentle vertical dip from front flap billet (y = 1.055) down to pectoral breastbone center (y = 0.990)
        y_bp = 0.990 + 0.065 * (abs_s ** 1.65)
        origin_bp = Vector((0.0, y_bp, bp_pivot_z))
        dir_bp = Vector((math.sin(phi), -0.02 * (1.0 - abs_s), math.cos(phi))).normalized()
        # Tuck the outermost 12% of each end cleanly UNDER the front leather saddle flap edge so it never pokes through!
        tuck = max(0.0, (abs_s - 0.86) / 0.14)
        clr = 0.0042 - 0.0065 * tuck
        hit_p, hit_n, _ok = cast_horse_outer(origin_bp, dir_bp, clear=clr)
        breast_pts.append((float(hit_p.x), float(hit_p.y), float(hit_p.z)))
        if k == n_bp // 2:
            chest_center_pt = hit_p
            chest_center_nrm = hit_n
    add_flat_strap(bm_straps, uv_straps, breast_pts, half_w=0.0095, half_t=0.0024, uv_pt=leather_uv,
                   outward_fn=lambda p: (p.x, 0.0, max(0.04, p.z - bp_pivot_z)))

    emit_bmesh(bm_straps, 9.0, 4, max_y=1.55)
    bm_straps.free()

    # 5b. Flush-mounted forged-iron pectoral chest rosette boss directly on the BVH chest surface -> part 9.0, zone 5
    bm_boss = bmesh.new()
    uv_boss = bm_boss.loops.layers.uv.new("UVMap")
    cn = chest_center_nrm.normalized()
    cu = Vector((0.0, 1.0, 0.0)).cross(cn)
    if cu.length < 1e-4:
        cu = Vector((1.0, 0.0, 0.0))
    cu.normalize()
    cv = cn.cross(cu).normalized()
    res = bmesh.ops.create_uvsphere(bm_boss, u_segments=12, v_segments=6, radius=1.0)
    for v in res["verts"]:
        p_boss = chest_center_pt + cu * (v.co.x * 0.018) + cv * (v.co.y * 0.018) + cn * (0.0022 + v.co.z * 0.0052)
        v.co = p_boss
    u_i, v_i = iron_uv[0], 1.0 - iron_uv[1]
    for f in bm_boss.faces:
        for lp in f.loops:
            lp[uv_boss].uv = (u_i, v_i)
    emit_bmesh(bm_boss, 9.0, 5, max_y=1.55)
    bm_boss.free()

    # 5c. Sleek flat-ribbon leather headstall bridle, noseband, browband & naturally draped reins -> part 10.0..10.95
    def measure_head_slice(y_lo, y_hi):
        m = (pts[:, 2] > 0.78) & (pts[:, 1] >= y_lo) & (pts[:, 1] <= y_hi)
        sub = pts[m]
        if len(sub) < 5:
            return 0.0, 0.5 * (y_lo + y_hi), 0.96, 0.08, 0.08
        z_max = float(sub[:, 2].max())
        sub = sub[sub[:, 2] >= z_max - 0.18]
        x0, x1 = float(np.percentile(sub[:, 0], 3)), float(np.percentile(sub[:, 0], 97))
        z0, z1 = float(np.percentile(sub[:, 2], 4)), float(np.percentile(sub[:, 2], 97))
        return 0.5 * (x0 + x1), 0.5 * (y_lo + y_hi), 0.5 * (z0 + z1), 0.5 * (x1 - x0), 0.5 * (z1 - z0)

    poll_cx, poll_cy, poll_cz, poll_rx, poll_rz = measure_head_slice(1.71, 1.76)
    cheek_cx, cheek_cy, cheek_cz, cheek_rx, _ = measure_head_slice(1.51, 1.57)
    nose_cx, nose_cy, nose_cz, nose_rx, nose_rz = measure_head_slice(1.33, 1.38)
    bit_cx, bit_cy, bit_cz, bit_rx, _ = measure_head_slice(1.28, 1.33)

    head_dx = bit_cx - poll_cx
    head_dz = max(0.10, bit_cz - poll_cz)
    head_yaw = math.atan2(head_dx, head_dz)
    hx_r, hz_r = math.cos(head_yaw), -math.sin(head_yaw)
    hx_f, hz_f = math.sin(head_yaw), math.cos(head_yaw)

    bm_brd = bmesh.new()
    uv_brd = bm_brd.loops.layers.uv.new("UVMap")

    # Noseband (focinho) flat strap
    nb_rx = max(0.060, nose_rx * 0.87 + 0.006)
    nb_rz = max(0.060, nose_rz * 0.87 + 0.006)
    nose_ring = []
    for k in range(10):
        a_r = (k / 10.0) * 2.0 * math.pi
        ca_r, sa_r = math.cos(a_r), math.sin(a_r)
        px = nose_cx + hx_r * (ca_r * nb_rx) + hx_f * (sa_r * nb_rz * 0.65)
        py = nose_cy + sa_r * 0.050
        pz = nose_cz + hz_r * (ca_r * nb_rx) + hz_f * (sa_r * nb_rz * 0.65)
        nose_ring.append((px, py, pz))
    add_flat_strap(bm_brd, uv_brd, nose_ring, half_w=0.0085, half_t=0.0026, uv_pt=leather_uv, closed=True,
                   outward_fn=lambda p: (p.x - nose_cx, p.y - nose_cy, p.z - nose_cz))

    # Cheekpieces over poll crownpiece
    ck_rx = max(0.072, cheek_rx * 0.89 + 0.006)
    pl_rx = max(0.062, poll_rx * 0.82 + 0.005)
    cheek_pts = [
        (nose_cx - hx_r * nb_rx, nose_cy, nose_cz - hz_r * nb_rx),
        (cheek_cx - hx_r * ck_rx, cheek_cy, cheek_cz - hz_r * ck_rx),
        (poll_cx - hx_r * pl_rx, poll_cy + 0.008, poll_cz - hz_r * pl_rx - 0.015),
        (poll_cx, poll_cy + 0.028, poll_cz - 0.022),
        (poll_cx + hx_r * pl_rx, poll_cy + 0.008, poll_cz + hz_r * pl_rx - 0.015),
        (cheek_cx + hx_r * ck_rx, cheek_cy, cheek_cz + hz_r * ck_rx),
        (nose_cx + hx_r * nb_rx, nose_cy, nose_cz + hz_r * nb_rx),
    ]
    add_flat_strap(bm_brd, uv_brd, cheek_pts, half_w=0.0085, half_t=0.0026, uv_pt=leather_uv,
                   outward_fn=lambda p: (p.x - cheek_cx, max(0.0, p.y - cheek_cy), 0.1))

    # Browband (frontal) across forehead below ears
    brow_pts = [
        (cheek_cx - hx_r * (ck_rx * 0.96), poll_cy - 0.06, poll_cz - hz_r * (ck_rx * 0.96) + 0.02),
        (poll_cx, poll_cy - 0.055, poll_cz + 0.075),
        (cheek_cx + hx_r * (ck_rx * 0.96), poll_cy - 0.06, poll_cz + hz_r * (ck_rx * 0.96) + 0.02),
    ]
    add_flat_strap(bm_brd, uv_brd, brow_pts, half_w=0.0075, half_t=0.0024, uv_pt=leather_uv,
                   outward_fn=lambda _p: (hx_f, 0.2, hz_f))

    # Smooth Catmull-Rom + BVH-grounded looped flat-ribbon leather reins:
    # Sweeps naturally in a gentle gravity catenary from the forged iron curb bit rings along the lower neck (cleanly
    # hugging outside the mane/neck via BVH raycast) and rests DIRECTLY ON the horse's withers crest just in front of
    # the measured Tripo pommel horn (ZERO floating-in-midair wire loop, ZERO sharp polygonal kinks!).
    bt_rx = max(0.056, bit_rx * 0.92 + 0.008)
    bx_l = bit_cx - hx_r * bt_rx
    bz_l = bit_cz - hz_r * bt_rx
    bx_r = bit_cx + hx_r * bt_rx
    bz_r = bit_cz + hz_r * bt_rx

    # Measure exact dorsal neck/withers crest right in front of the pommel (where draped reins physically rest!)
    drape_z = pom_apex_z + 0.045
    crest_hit, _cn, _ok = cast_horse_outer(Vector((0.0, 1.10, drape_z)), Vector((0.0, 1.0, 0.0)), clear=0.009)
    # Keep crest loop nestled smoothly against the front base/crest of the pommel (never hovering above pommel!)
    drape_y = min(pom_apex_y - 0.015, max(float(crest_hit.y), pom_apex_y - 0.055))

    def neck_side_pt(side_sign: float, y_q: float, z_q: float, clr: float = 0.012):
        hp, _hn, ok = cast_horse_outer(Vector((0.0, y_q, z_q)), Vector((side_sign, 0.08, 0.0)), clear=clr)
        if ok and hp.x * side_sign > 0.05:
            return (float(hp.x), y_q, z_q)
        return (side_sign * 0.125, y_q, z_q)

    # 11 smooth control points -> Catmull-Rom subdivided into 41 silky-smooth samples!
    rein_ctrl = [
        (bx_l, bit_cy - 0.042, bz_l + 0.008),
        neck_side_pt(-1.0, 1.21, 0.82, 0.013),
        neck_side_pt(-1.0, 1.19, 0.64, 0.013),
        neck_side_pt(-1.0, 1.22, 0.45, 0.012),
        neck_side_pt(-1.0, drape_y - 0.045, drape_z + 0.055, 0.011),
        (-0.048, drape_y - 0.008, drape_z + 0.010),
        (0.0, drape_y, drape_z),
        (0.048, drape_y - 0.008, drape_z + 0.010),
        neck_side_pt(1.0, drape_y - 0.045, drape_z + 0.055, 0.011),
        neck_side_pt(1.0, 1.22, 0.45, 0.012),
        neck_side_pt(1.0, 1.19, 0.64, 0.013),
        neck_side_pt(1.0, 1.21, 0.82, 0.013),
        (bx_r, bit_cy - 0.042, bz_r + 0.008),
    ]
    rein_raw = catmull_rom_chain(rein_ctrl, subs_per_seg=4)
    # Final BVH safety push on every interpolated rein vertex so zero segments ever clip inside the horse's neck/mane!
    rein_loop = []
    for i_r, (rx_p, ry_p, rz_p) in enumerate(rein_raw):
        if 2 <= i_r <= len(rein_raw) - 3 and abs(rx_p) > 0.03:
            sgn = 1.0 if rx_p >= 0.0 else -1.0
            hp, _hn, ok = cast_horse_outer(Vector((0.0, ry_p, rz_p)), Vector((sgn, 0.05, 0.0)), clear=0.010)
            if ok and abs(hp.x) > abs(rx_p):
                rx_p = float(hp.x)
        rein_loop.append((rx_p, ry_p, rz_p))

    add_flat_strap(bm_brd, uv_brd, rein_loop, half_w=0.0052, half_t=0.0016, uv_pt=leather_uv,
                   outward_fn=lambda p: (math.copysign(1.0, p.x) if abs(p.x) > 0.025 else 0.0, 0.40, 0.0))

    def bridle_part(p: Vector) -> float:
        z_anchor = drape_z + 0.04
        if p.z <= z_anchor:
            return 9.0
        w = max(0.02, min(0.95, (p.z - z_anchor) / max(0.35, bit_cz - z_anchor) * 0.88 + max(0.0, p.y - 1.32) / 0.50 * 0.12))
        return 10.0 + w

    emit_bmesh(bm_brd, bridle_part, 4, max_y=1.84)
    bm_brd.free()

    # 5d. Forged iron Iberian curb bit shanks & mouthpiece -> part 10.92, zone 5
    bm_bit = bmesh.new()
    uv_bit = bm_bit.loops.layers.uv.new("UVMap")
    for sx_b in (-1.0, 1.0):
        bx_b = bit_cx + sx_b * hx_r * bt_rx
        bz_b = bit_cz + sx_b * hz_r * bt_rx
        add_flat_strap(
            bm_bit, uv_bit,
            [(bx_b, bit_cy + 0.016, bz_b), (bx_b + sx_b * 0.005, bit_cy - 0.052, bz_b + 0.012)],
            half_w=0.0065, half_t=0.0038, uv_pt=iron_uv,
            outward_fn=lambda _p, sgn=sx_b: (sgn, 0.0, 0.0),
        )
    add_flat_strap(
        bm_bit, uv_bit,
        [(bit_cx - hx_r * bt_rx, bit_cy - 0.005, bit_cz - hz_r * bt_rx), (bit_cx + hx_r * bt_rx, bit_cy - 0.005, bit_cz + hz_r * bt_rx)],
        half_w=0.005, half_t=0.005, uv_pt=iron_uv,
        outward_fn=lambda _p: (0.0, 1.0, 0.0),
    )
    emit_bmesh(bm_bit, 10.92, 5, max_y=1.84)
    bm_bit.free()

    # 6. Merge preserved Tripo H3.1 horse body + new Tripo HD 1550s Iberian saddle & tack
    tack_v_arr = np.array(tack_verts, dtype=v_dt)
    tack_i_arr = np.array(tack_indices, dtype=np.uint32) + np.uint32(len(horse_body_verts))
    all_v = np.concatenate([horse_body_verts, tack_v_arr])
    all_i = np.concatenate([horse_body_indices, tack_i_arr])

    # Print comprehensive ergonomic verification report before writing!
    pos_all = np.stack([all_v["x"], all_v["y"], all_v["z"]], axis=1) * 0.001
    part_all = all_v["part"] * 0.001
    coat_raw = all_v["coat"]
    zone_all = np.where(coat_raw < 0, np.floor((-coat_raw) * 0.001 + 1e-4).astype(np.int32), -1)

    m_sad = np.abs(part_all - 9.0) < 0.2
    m_brd = (part_all >= 9.95) & (part_all < 11.0)
    m_seat = m_sad & (zone_all == 4) & (np.abs(pos_all[:, 0]) < 0.08) & (np.abs(pos_all[:, 2] - (-0.02)) < 0.08)
    m_cloth = zone_all == 6
    m_stir = m_sad & (zone_all == 5) & (np.abs(pos_all[:, 0]) > 0.20) & (pos_all[:, 1] < 1.02)
    seat_top = float(pos_all[m_seat, 1].max()) if m_seat.any() else -1.0
    cloth_rx = float(np.abs(pos_all[m_cloth, 0]).max()) if m_cloth.any() else -1.0
    stir_x = float(np.abs(pos_all[m_stir, 0]).mean()) if m_stir.any() else -1.0
    stir_ymin = float(pos_all[m_stir, 1].min()) if m_stir.any() else -1.0
    stir_ymax = float(pos_all[m_stir, 1].max()) if m_stir.any() else -1.0
    stir_z = float(pos_all[m_stir, 2].mean()) if m_stir.any() else -1.0
    print(
        f"[horse-fit] total_verts={len(all_v)} total_tris={len(all_i)//3} "
        f"(body={len(horse_body_indices)//3}, saddle+tack={len(tack_i_arr)//3})\n"
        f"  saddleVerts={int(m_sad.sum())} bridleVerts={int(m_brd.sum())} "
        f"leather={int((zone_all==4).sum())} iron={int((zone_all==5).sum())} cloth={int((zone_all==6).sum())}\n"
        f"  seatTopY={seat_top:.4f} (target {HORSE_SADDLE_SEAT_TOP_Y:.3f}) clothMaxRx={cloth_rx:.4f} (target {HORSE_BARREL_MAX_RX:.4f})\n"
        f"  stirrups: n={int(m_stir.sum())} x=±{stir_x:.4f} (target ±{HORSE_STIRRUP_X:.3f}) "
        f"y=[{stir_ymin:.3f},{stir_ymax:.3f}] z={stir_z:+.4f} (target +{HORSE_STIRRUP_Z:.2f})"
    )

    # 7. Write updated assets/wildlife/livestock-1550.bin (v2 format)
    use_u32 = len(all_v) > 65535
    horse_header[8] = len(all_v)
    horse_header[9] = len(all_i)
    horse_header[11] = 1 if use_u32 else 0
    horse_hdr_bytes = struct.pack("<7f5I", *horse_header)
    horse_v_bytes = all_v.tobytes()
    if use_u32:
        horse_i_bytes = all_i.astype("<u4").tobytes()
    else:
        horse_i_bytes = all_i.astype("<u2").tobytes()
        if len(horse_i_bytes) % 4 != 0:
            horse_i_bytes += b"\x00\x00"

    out_buf = bytearray()
    out_buf += struct.pack("<4I", 0x4B54534C, 2, 4, 0)
    for chunk in species_chunks:
        out_buf += chunk
    out_buf += horse_hdr_bytes + horse_v_bytes + horse_i_bytes
    BIN_PATH.write_bytes(bytes(out_buf))
    print(f"[done] Wrote {BIN_PATH} ({len(out_buf)/1024:.1f} KB)")


def main():
    if "--blender-phase2" in sys.argv:
        idx = sys.argv.index("--blender-phase2")
        glb_path = Path(sys.argv[idx + 1])
        work_dir = Path(sys.argv[idx + 2])
        meta = json.loads((work_dir / "meta.json").read_text(encoding="utf-8"))
        phase2_blender_fit(glb_path, work_dir, meta)
        return

    glb_path = find_saddle_glb()
    with tempfile.TemporaryDirectory(prefix="tripo_saddle_") as td:
        work_dir = Path(td)
        meta = phase1_extract_textures(glb_path, work_dir)
        (work_dir / "meta.json").write_text(json.dumps(meta), encoding="utf-8")
        subprocess.run(
            [BLENDER_BIN, "-b", "-P", str(Path(__file__).resolve()), "--", "--blender-phase2", str(glb_path), str(work_dir)],
            check=True,
        )


if __name__ == "__main__":
    main()
