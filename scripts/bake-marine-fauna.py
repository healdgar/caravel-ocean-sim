#!/usr/bin/env python3
# Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
"""Canonical Tripo HD v3.1 Ultra GLB ingestion & PBR atlas baker for Waterworld's
shallow-water marine fauna One-Continuum (AGENTS.md rules 1-3).

Pipeline (Nano Banana 3 studio refs -> Tripo HD v3.1 Ultra PBR GLBs -> One Continuum):
  1. Loads all 12 sculpted Tripo HD v3.1 Ultra PBR GLBs from `.tripo/marine-fauna/tripo-manifest.json`.
  2. Applies verified canonical orientation (+Z snout/front, +Y dorsal/up, ±X symmetric),
     true metric biological scaling, seabed grounding (min_y = 0 for benthic species, centered Y for fish),
     and verifies strictly positive outward CCW signed volume (`signedVol > 0`).
  3. Extracts native 2K Tripo PBR textures (baseColorTexture, normalTexture, metallicRoughnessTexture)
     and packs all 12 species into two 4096x3072 (4x3 grid of 1024x1024 tiles) WebP PBR atlases:
       - `assets/marine-fauna/fauna-albedo.webp` (RGB = Tripo sRGB albedo, A = safe-alpha [128..255] iridescence)
       - `assets/marine-fauna/fauna-detail.webp` (RGB = Tripo OpenGL tangent normal, A = safe-alpha [128..255] PBR roughness)
  4. Samples native Tripo albedo per vertex (so distant morphs & horizon splats match full-res species colors)
     and computes smooth analytical GPU SWIM animation attributes (`along`, `flex`, `phase`, `organ`)
     directly on the watertight sculpted mesh so fish swim, crabs scuttle sideways, lobsters walk, and
     giant clams gently breathe with zero seam tearing.
  5. Writes `/tmp/waterworld-marine-fauna/*.mfn` + `index.json` consumed by `scripts/prepare-marine-fauna.mjs`.

Usage:
  python3 scripts/bake-marine-fauna.py [--out=/tmp/waterworld-marine-fauna] [--tile=1024] [--audit-sheet=path.png]
"""
from __future__ import annotations

import argparse
from dataclasses import dataclass
import json
import math
from pathlib import Path
import struct

import numpy as np
from PIL import Image, ImageDraw
import trimesh

MFN_MAGIC = 0x4D464E31  # 'MFN1'
MFN_VERSION = 1

WATERWORLD = Path(__file__).resolve().parents[1]
TRIPO_MANIFEST = WATERWORLD / ".tripo" / "marine-fauna" / "tripo-manifest.json"
ASSETS_OUT = WATERWORLD / "assets" / "marine-fauna"
GRID_COLS = 4
GRID_ROWS = 3


def srgb_to_lin_arr(rgb_u8: np.ndarray) -> np.ndarray:
    c = np.clip(rgb_u8.astype(np.float32) / 255.0, 0.0, 1.0)
    return np.where(c <= 0.04045, c / 12.92, np.power((c + 0.055) / 1.055, 2.4)).astype(np.float32)


def pack_safe_alpha(u01: np.ndarray) -> np.ndarray:
    """Encode [0, 1] into [128, 255] so WebP/PNG decoders never destroy RGB under low alpha."""
    return np.clip(np.round(128.0 + np.clip(u01, 0.0, 1.0) * 127.0), 128, 255).astype(np.uint8)


def smoothstep(edge0: float, edge1: float, x: np.ndarray) -> np.ndarray:
    t = np.clip((x - edge0) / max(edge1 - edge0, 1e-6), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


@dataclass(frozen=True)
class SpeciesSpec:
    id: int
    key: str
    display_name: str
    group: str
    anim_mode: int
    layer: int
    yaw_deg: float          # Verified Y-axis rotation to snap front/snout -> +Z (or clam hinge -> Z)
    scale_axis: str         # 'z' (length along Z), 'x' (width along X), or 'xz' (max horizontal span)
    target_metric_m: float  # Real metric biological size along scale_axis
    iridescence: float      # Base guanine/nacre sheen [0..1]
    scale_range: tuple[float, float]
    swim_speed: float
    school_size: int


CATALOGUE: list[SpeciesSpec] = [
    # Fish (anim_mode = 0): Tripo aligned snout -> -Z, tail -> +Z; rotate 180 deg -> snout +Z, tail -Z!
    SpeciesSpec(0,  "blue_tang",        "Atlantic Blue Tang",        "fish",       0, 0,  180.0, "z",  0.26, 0.72, (0.85, 1.25), 0.85, 6),
    SpeciesSpec(1,  "parrotfish",       "Stoplight Parrotfish",      "fish",       0, 1,  180.0, "z",  0.42, 0.85, (0.82, 1.22), 0.72, 3),
    SpeciesSpec(2,  "sergeant_major",   "Sergeant Major Damselfish", "fish",       0, 2,  180.0, "z",  0.19, 0.92, (0.85, 1.28), 0.78, 7),
    SpeciesSpec(3,  "sea_bream",        "White Sea Bream",           "fish",       0, 3,  180.0, "z",  0.33, 0.90, (0.82, 1.24), 0.82, 6),
    SpeciesSpec(4,  "atlantic_pollock", "Atlantic Pollock",          "fish",       0, 4,  180.0, "z",  0.52, 0.65, (0.80, 1.26), 0.96, 5),
    # Crustaceans (anim_mode = 1):
    #   Lobsters: Tripo aligned head/antennae -> -Z, tail -> +Z; rotate 180 deg -> head +Z!
    #   Crabs:    Tripo aligned front claws -> +X, splayed legs -> ±Z; rotate -90 deg -> front claws +Z, legs ±X!
    SpeciesSpec(5,  "spiny_lobster",    "Caribbean Spiny Lobster",   "crustacean", 1, 5,  180.0, "z",  0.54, 0.25, (0.85, 1.20), 0.18, 1),
    SpeciesSpec(6,  "atlantic_lobster", "Atlantic Clawed Lobster",   "crustacean", 1, 6,  180.0, "z",  0.46, 0.28, (0.86, 1.22), 0.16, 1),
    SpeciesSpec(7,  "shore_crab",       "Rock Shore Crab",           "crustacean", 1, 7,  -90.0, "x",  0.22, 0.16, (0.82, 1.30), 0.22, 1),
    SpeciesSpec(8,  "blue_crab",        "Atlantic Blue Crab",        "crustacean", 1, 8,  -90.0, "x",  0.27, 0.34, (0.85, 1.25), 0.26, 1),
    # Mollusks (anim_mode = 2):
    #   Giant clam: Tripo aligned hinge -> X, valves open along ±Z; rotate +90 deg -> hinge Z, valves ±X!
    SpeciesSpec(9,  "queen_conch",      "Queen Conch",               "mollusk",    2, 9,    0.0, "xz", 0.26, 0.22, (0.85, 1.22), 0.00, 1),
    SpeciesSpec(10, "giant_clam",       "Fluted Giant Clam",         "mollusk",    2, 10,  90.0, "z",  0.42, 0.30, (0.80, 1.28), 0.00, 1),
    SpeciesSpec(11, "blue_mussel",      "Blue Mussel Bed Cluster",   "mollusk",    2, 11,   0.0, "xz", 0.32, 0.52, (0.85, 1.38), 0.00, 1),
]


def rotate_y(arr: np.ndarray, deg: float) -> np.ndarray:
    if abs(deg) < 1e-6:
        return arr.copy()
    rad = math.radians(deg)
    c, s = math.cos(rad), math.sin(rad)
    out = arr.copy()
    x, z = arr[:, 0], arr[:, 2]
    out[:, 0] = x * c + z * s
    out[:, 2] = -x * s + z * c
    return out


def compute_smooth_normals(pos: np.ndarray, tris: np.ndarray) -> np.ndarray:
    nrm = np.zeros_like(pos, dtype=np.float64)
    p0 = pos[tris[:, 0]].astype(np.float64)
    p1 = pos[tris[:, 1]].astype(np.float64)
    p2 = pos[tris[:, 2]].astype(np.float64)
    fn = np.cross(p1 - p0, p2 - p0)
    np.add.at(nrm, tris[:, 0], fn)
    np.add.at(nrm, tris[:, 1], fn)
    np.add.at(nrm, tris[:, 2], fn)
    lens = np.linalg.norm(nrm, axis=1, keepdims=True)
    bad = lens[:, 0] < 1e-10
    nrm = np.where(bad[:, None], np.array([0.0, 1.0, 0.0]), nrm / np.maximum(lens, 1e-10))
    return nrm.astype(np.float32)


def compute_swim_attributes(spec: SpeciesSpec, pos: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """Compute smooth, seam-free analytical GPU SWIM weights (`along`, `flex`, `phase`, `organ`)
    directly from the normalized sculpted Tripo mesh geometry."""
    n = len(pos)
    x, y, z = pos[:, 0], pos[:, 1], pos[:, 2]
    xmin, xmax = float(x.min()), float(x.max())
    ymin, ymax = float(y.min()), float(y.max())
    zmin, zmax = float(z.min()), float(z.max())
    xspan = max(xmax - xmin, 1e-4)
    yspan = max(ymax - ymin, 1e-4)
    zspan = max(zmax - zmin, 1e-4)
    half_x = 0.5 * xspan

    along = np.full(n, 0.5, dtype=np.float32)
    flex = np.zeros(n, dtype=np.float32)
    phase = np.zeros(n, dtype=np.float32)
    organ = np.zeros(n, dtype=np.uint8)

    if spec.anim_mode == 0:
        # Fish: snout = +Z (u=0), tail tip = -Z (u=1).
        # Smooth continuous carangiform S-wave flex from rigid head (u < 0.16) to full sweep at forked caudal tail!
        u = np.clip((zmax - z) / zspan, 0.0, 1.0)
        along = u.astype(np.float32)
        flex = np.power(np.clip((u - 0.16) / 0.84, 0.0, 1.0), 1.65).astype(np.float32)
        # Identify outer paired pectoral fin blades smoothly (lateral protrusions in shoulder zone)
        # Keep flex smooth from body wall outward so pectorals gently scull without any discontinuity!
        torso_half_w = float(np.percentile(np.abs(x[(u > 0.18) & (u < 0.55)]), 72))
        pect_zone = (u > 0.16) & (u < 0.54) & (y < ymin + 0.56 * yspan) & (np.abs(x) > torso_half_w * 1.15)
        if np.any(pect_zone):
            p_left = pect_zone & (x < 0.0)
            p_right = pect_zone & (x >= 0.0)
            organ[p_left] = 2
            organ[p_right] = 3
            p_flex = smoothstep(torso_half_w * 1.12, max(half_x, torso_half_w * 1.45), np.abs(x))
            flex[pect_zone] = np.maximum(flex[pect_zone], p_flex[pect_zone] * 0.85).astype(np.float32)
            phase[p_right] = 0.5
        return along, flex, phase, organ

    if spec.anim_mode == 1:
        # Crustaceans (lobsters & crabs): +Z = front/claws, ±X = splayed walking legs, min_y = 0.
        u_z = np.clip((z - zmin) / zspan, 0.0, 1.0)
        along = u_z.astype(np.float32)
        is_crab = spec.key in ("shore_crab", "blue_crab")
        # Carapace core thresholds separating body shell from outer jointed legs & front claws/antennae
        core_x = half_x * (0.42 if is_crab else 0.24)
        front_z = zmin + zspan * (0.68 if is_crab else 0.72)
        leg_y_hi = ymin + yspan * (0.72 if is_crab else 0.76)

        is_front = z > front_z
        is_leg = (~is_front) & (np.abs(x) > core_x) & (y < leg_y_hi)

        # Walking legs (organ 2 = left -X, organ 3 = right +X): smooth flex ramp from hip (0) -> foot tip (1),
        # continuous metachronal wave phase along Z + 0.5 left/right alternation!
        l_mask = is_leg & (x < 0.0)
        r_mask = is_leg & (x >= 0.0)
        organ[l_mask] = 2
        organ[r_mask] = 3
        leg_flex = smoothstep(core_x, max(half_x * 0.96, core_x + 1e-3), np.abs(x))
        flex[is_leg] = np.power(leg_flex[is_leg], 1.15).astype(np.float32)
        leg_ph = (u_z * 2.2) % 1.0
        phase[l_mask] = leg_ph[l_mask].astype(np.float32)
        phase[r_mask] = ((leg_ph[r_mask] + 0.5) % 1.0).astype(np.float32)

        # Front claws & sweeping antennae (organ 5): smooth flex from base to claw/antenna tip
        organ[is_front] = 5
        front_flex = smoothstep(front_z, zmax, z)
        flex[is_front] = np.power(front_flex[is_front], 1.25).astype(np.float32)
        phase[is_front & (x >= 0.0)] = 0.5
        return along, flex, phase, organ

    # Mollusks (anim_mode = 2):
    if spec.key == "giant_clam":
        # Hinge along Z, twin fluted calcareous valves open along ±X, ruffled cobalt mantle nestled in upper center!
        u_y = np.clip((y - ymin) / yspan, 0.0, 1.0)
        along = u_y.astype(np.float32)
        # Outer valves (organ 2 = -X, organ 3 = +X) vs central upper mantle (organ 5)
        mantle_mask = (np.abs(x) < half_x * 0.52) & (u_y > 0.36)
        valve_l = (~mantle_mask) & (x < 0.0)
        valve_r = (~mantle_mask) & (x >= 0.0)
        organ[valve_l] = 2
        organ[valve_r] = 3
        organ[mantle_mask] = 5
        # Smooth flex weight: 0 at ventral hinge & center line -> 1 at scalloped rims / mantle ripples!
        flex[mantle_mask] = (smoothstep(0.36, 0.85, u_y[mantle_mask]) * 0.85).astype(np.float32)
        v_flex = smoothstep(0.10, 0.85, u_y) * smoothstep(half_x * 0.12, half_x * 0.55, np.abs(x))
        flex[~mantle_mask] = v_flex[~mantle_mask].astype(np.float32)
    elif spec.key == "blue_mussel":
        u_y = np.clip((y - ymin) / yspan, 0.0, 1.0)
        along = u_y.astype(np.float32)
        organ[x < 0.0] = 2
        organ[x >= 0.0] = 3
        flex = (smoothstep(0.25, 0.95, u_y) * smoothstep(half_x * 0.10, half_x * 0.45, np.abs(x)) * 0.35).astype(np.float32)
    else:
        # Queen Conch: rigid heavy spiral calcareous shell
        along = np.clip((z - zmin) / zspan, 0.0, 1.0).astype(np.float32)
        flex[:] = 0.0
        organ[:] = 0
    return along, flex, phase, organ


def load_tripo_species(spec: SpeciesSpec, glb_path: Path, tile_size: int) -> tuple[dict, Image.Image, Image.Image]:
    scene = trimesh.load(glb_path, process=False)
    geoms = list(scene.geometry.values()) if isinstance(scene, trimesh.Scene) else [scene]
    if not geoms:
        raise RuntimeError(f"No geometry in {glb_path}")
    mesh = geoms[0] if len(geoms) == 1 else trimesh.util.concatenate(geoms)
    mat = geoms[0].visual.material

    pos = np.asarray(mesh.vertices, dtype=np.float64)
    tris = np.asarray(mesh.faces, dtype=np.uint32)
    uv_raw = np.asarray(mesh.visual.uv, dtype=np.float32)
    # trimesh flips glTF V to OpenGL (v=0 at bottom); convert to WebGPU top-left V (v=0 at PIL row 0)!
    uv = np.column_stack([
        np.clip(uv_raw[:, 0] % 1.0, 0.0, 1.0),
        np.clip((1.0 - uv_raw[:, 1]) % 1.0, 0.0, 1.0),
    ]).astype(np.float32)

    # 1. Canonical rotation (+Z snout/front, +Y dorsal/up)
    pos = rotate_y(pos, spec.yaw_deg)

    # 2. Scale uniformly to exact real metric biological size
    lo, hi = pos.min(axis=0), pos.max(axis=0)
    ext = hi - lo
    if spec.scale_axis == "z":
        src_span = float(ext[2])
    elif spec.scale_axis == "x":
        src_span = float(ext[0])
    else:
        src_span = float(max(ext[0], ext[2]))
    scale = spec.target_metric_m / max(src_span, 1e-5)
    pos *= scale

    # 3. Canonical pivot: centered in XZ; fish centered vertically in Y, benthic animals grounded flush at y=0
    lo, hi = pos.min(axis=0), pos.max(axis=0)
    pos[:, 0] -= 0.5 * (lo[0] + hi[0])
    pos[:, 2] -= 0.5 * (lo[2] + hi[2])
    if spec.anim_mode == 0:
        pos[:, 1] -= 0.5 * (lo[1] + hi[1])
    else:
        # Seat at 0.3rd percentile Y so feet/shell bottom rest flush without one stray micro-bump lifting the body
        ground_y = float(np.percentile(pos[:, 1], 0.3))
        pos[:, 1] -= ground_y
        pos[:, 1] = np.maximum(pos[:, 1], 0.0)

    pos_f32 = pos.astype(np.float32)

    # 4. Verify outward CCW winding (signed volume strictly > 0)
    p0 = pos[tris[:, 0]]
    p1 = pos[tris[:, 1]]
    p2 = pos[tris[:, 2]]
    signed_vol = float(np.sum(np.einsum("ij,ij->i", p0, np.cross(p1, p2))) / 6.0)
    if signed_vol < 0.0:
        tris = tris[:, [0, 2, 1]].copy()
        signed_vol = -signed_vol
    assert signed_vol > 0.0, f"{spec.key} has non-positive signed volume ({signed_vol})"

    nrm_f32 = compute_smooth_normals(pos_f32, tris)

    # 5. Extract native Tripo PBR textures (baseColor, normal, roughness from metallicRoughness.G)
    bc_img = getattr(mat, "baseColorTexture", None)
    nm_img = getattr(mat, "normalTexture", None)
    mr_img = getattr(mat, "metallicRoughnessTexture", None)
    if bc_img is None:
        raise RuntimeError(f"Missing baseColorTexture in {glb_path}")
    bc_rgb = bc_img.convert("RGB").resize((tile_size, tile_size), Image.Resampling.LANCZOS)
    bc_arr = np.asarray(bc_rgb, dtype=np.uint8)

    if nm_img is not None:
        nm_rgb = nm_img.convert("RGB").resize((tile_size, tile_size), Image.Resampling.LANCZOS)
        nm_arr = np.asarray(nm_rgb, dtype=np.uint8)
    else:
        nm_arr = np.full((tile_size, tile_size, 3), [128, 128, 255], dtype=np.uint8)

    if mr_img is not None:
        mr_rgb = mr_img.convert("RGB").resize((tile_size, tile_size), Image.Resampling.LANCZOS)
        rough_u01 = np.asarray(mr_rgb, dtype=np.float32)[..., 1] / 255.0
    else:
        rough_u01 = np.full((tile_size, tile_size), 0.35 if spec.anim_mode == 0 else 0.50, dtype=np.float32)

    # Pack WebKit/iOS-safe alpha tiles
    irid_a = pack_safe_alpha(np.full((tile_size, tile_size), spec.iridescence, dtype=np.float32))
    rough_a = pack_safe_alpha(np.clip(rough_u01, 0.08, 0.95))
    alb_tile = Image.fromarray(np.dstack([bc_arr, irid_a]), mode="RGBA")
    det_tile = Image.fromarray(np.dstack([nm_arr, rough_a]), mode="RGBA")

    # 6. Sample true linear Tripo albedo per vertex (drives far-body morphs & horizon splats accurately!)
    tx = np.clip(np.round(uv[:, 0] * (tile_size - 1)).astype(np.int32), 0, tile_size - 1)
    ty = np.clip(np.round(uv[:, 1] * (tile_size - 1)).astype(np.int32), 0, tile_size - 1)
    v_srgb = bc_arr[ty, tx]
    col_lin = srgb_to_lin_arr(v_srgb)

    # 7. Compute smooth GPU SWIM animation attributes
    along, flex, phase, organ = compute_swim_attributes(spec, pos_f32)

    lo_f, hi_f = pos_f32.min(axis=0), pos_f32.max(axis=0)
    span = float(max(hi_f[0] - lo_f[0], hi_f[2] - lo_f[2], 0.05))
    height = float(max(hi_f[1] - lo_f[1], 0.03))
    mean_col = col_lin.mean(axis=0).tolist()

    return (
        {
            "vCount": len(pos_f32),
            "tCount": len(tris),
            "pos": pos_f32,
            "nrm": nrm_f32,
            "uv": uv,
            "col": col_lin,
            "vSrgb": v_srgb,
            "along": along,
            "flex": flex,
            "phase": phase,
            "organ": organ,
            "tris": tris,
            "height": height,
            "span": span,
            "length": float(hi_f[2] - lo_f[2]),
            "meanColour": [float(c) for c in mean_col],
            "signedVol": signed_vol,
        },
        alb_tile,
        det_tile,
    )


def render_canonical_audit(meshes: list[tuple[SpeciesSpec, dict]], out_path: Path) -> None:
    """Render 3-view orthographic audit of normalized canonical meshes (+Z forward/right in SIDE, +Z up in TOP)."""
    cell = 224
    sheet = Image.new("RGB", (cell * 3, cell * len(meshes)), (230, 232, 236))
    draw = ImageDraw.Draw(sheet)

    def proj(verts, faces, colors, ax_u, ax_v, ax_d):
        fc = verts[faces].mean(axis=1)
        fcol = colors[faces].mean(axis=1)
        u, v, d = fc[:, ax_u], fc[:, ax_v], fc[:, ax_d]
        umin, umax, vmin, vmax = u.min(), u.max(), v.min(), v.max()
        span = max(umax - umin, vmax - vmin, 1e-4) * 1.18
        uc, vc = 0.5 * (umin + umax), 0.5 * (vmin + vmax)
        pu = np.clip(np.round(((u - uc) / span + 0.5) * (cell - 1)).astype(np.int32), 0, cell - 1)
        pv = np.clip(np.round((0.5 - (v - vc) / span) * (cell - 1)).astype(np.int32), 0, cell - 1)
        order = np.argsort(d)
        img = np.full((cell, cell, 3), 232, dtype=np.uint8)
        cc = np.clip(fcol[order], 0, 255).astype(np.uint8)
        for dy in (0, 1):
            for dx in (0, 1):
                img[np.clip(pv[order] + dy, 0, cell - 1), np.clip(pu[order] + dx, 0, cell - 1)] = cc
        return Image.fromarray(img)

    for row, (spec, m) in enumerate(meshes):
        v, f, c = m["pos"], m["tris"], m["vSrgb"]
        sheet.paste(proj(v, f, c, 0, 2, 1), (0, row * cell))
        sheet.paste(proj(v, f, c, 2, 1, 0), (cell, row * cell))
        sheet.paste(proj(v, f, c, 0, 1, 2), (cell * 2, row * cell))
        draw.rectangle([4, row * cell + 4, 214, row * cell + 22], fill=(18, 22, 28))
        draw.text((8, row * cell + 7), f"{spec.id:02d} {spec.key} TOP(+Z=UP)", fill=(255, 255, 255))
        draw.rectangle([cell + 4, row * cell + 4, cell + 168, row * cell + 22], fill=(18, 22, 28))
        draw.text((cell + 8, row * cell + 7), "SIDE(+Z=RIGHT,+Y=UP)", fill=(255, 255, 255))
        draw.rectangle([cell * 2 + 4, row * cell + 4, cell * 2 + 148, row * cell + 22], fill=(18, 22, 28))
        draw.text((cell * 2 + 8, row * cell + 7), "FRONT(+X,+Y)", fill=(255, 255, 255))
    out_path.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(out_path, format="PNG")
    print(f"wrote canonical audit sheet: {out_path}", flush=True)


def write_mfn(path: Path, mesh: dict, layer: int, anim_mode: int) -> None:
    v_count = mesh["vCount"]
    t_count = mesh["tCount"]
    pad = (-v_count) & 3
    with path.open("wb") as f:
        f.write(struct.pack("<6I", MFN_MAGIC, MFN_VERSION, v_count, t_count, layer, anim_mode))
        f.write(mesh["pos"].astype("<f4").tobytes())
        f.write(mesh["nrm"].astype("<f4").tobytes())
        f.write(mesh["uv"].astype("<f4").tobytes())
        f.write(mesh["col"].astype("<f4").tobytes())
        f.write(mesh["along"].astype("<f4").tobytes())
        f.write(mesh["flex"].astype("<f4").tobytes())
        f.write(mesh["phase"].astype("<f4").tobytes())
        f.write(mesh["organ"].astype("<u1").tobytes())
        if pad:
            f.write(b"\x00" * pad)
        f.write(mesh["tris"].astype("<u4").tobytes())


def main() -> None:
    ap = argparse.ArgumentParser(description="Ingest Tripo HD v3.1 Ultra PBR marine fauna GLBs into canonical MFN + PBR atlases.")
    ap.add_argument("--out", type=Path, default=Path("/tmp/waterworld-marine-fauna"))
    ap.add_argument("--tile", type=int, default=1024, help="Per-species PBR atlas tile size (default 1024 -> 4096x3072 WebP)")
    ap.add_argument("--audit-sheet", type=Path, default=None)
    args = ap.parse_args()

    if not TRIPO_MANIFEST.exists():
        raise FileNotFoundError(f"Missing {TRIPO_MANIFEST}. Run `node scripts/tripo-marine-fauna.mjs` first.")
    manifest = json.loads(TRIPO_MANIFEST.read_text())
    glbs = manifest["glbs"]

    args.out.mkdir(parents=True, exist_ok=True)
    ASSETS_OUT.mkdir(parents=True, exist_ok=True)

    alb_atlas = Image.new("RGBA", (GRID_COLS * args.tile, GRID_ROWS * args.tile), (128, 128, 128, 255))
    det_atlas = Image.new("RGBA", (GRID_COLS * args.tile, GRID_ROWS * args.tile), (128, 128, 255, 200))

    entries = []
    audited: list[tuple[SpeciesSpec, dict]] = []
    for spec in CATALOGUE:
        glb_rel = glbs.get(spec.key)
        if not glb_rel:
            raise KeyError(f"Missing GLB entry for {spec.key} in {TRIPO_MANIFEST}")
        glb_path = WATERWORLD / glb_rel
        mesh, alb_tile, det_tile = load_tripo_species(spec, glb_path, args.tile)
        r, c = divmod(spec.layer, GRID_COLS)
        alb_atlas.paste(alb_tile, (c * args.tile, r * args.tile))
        det_atlas.paste(det_tile, (c * args.tile, r * args.tile))

        fname = f"{spec.key}.mfn"
        write_mfn(args.out / fname, mesh, spec.layer, spec.anim_mode)
        audited.append((spec, mesh))
        entries.append({
            "id": spec.id,
            "name": spec.key,
            "speciesName": spec.display_name,
            "group": spec.group,
            "animMode": spec.anim_mode,
            "layer": spec.layer,
            "file": fname,
            "source": "tripo-hd-v3.1-ultra",
            "vertices": mesh["vCount"],
            "triangles": mesh["tCount"],
            "height": round(mesh["height"], 4),
            "span": round(mesh["span"], 4),
            "length": round(mesh["length"], 4),
            "meanColour": [round(v, 5) for v in mesh["meanColour"]],
            "scaleRange": list(spec.scale_range),
            "swimSpeed": spec.swim_speed,
            "schoolSize": spec.school_size,
        })
        print(
            f"  [{spec.id:2d}] {spec.key:18s} ({spec.group:10s}) V={mesh['vCount']:5d} T={mesh['tCount']:5d} "
            f"span={mesh['span']:.3f}m h={mesh['height']:.3f}m lenZ={mesh['length']:.3f}m vol={mesh['signedVol']*1e6:.1f}cm3",
            flush=True,
        )

    alb_path = ASSETS_OUT / "fauna-albedo.webp"
    det_path = ASSETS_OUT / "fauna-detail.webp"
    alb_atlas.save(alb_path, format="WEBP", quality=88, method=6)
    det_atlas.save(det_path, format="WEBP", quality=92, method=6)
    print(f"wrote {alb_path} ({alb_path.stat().st_size / 1024:.1f} KB, {alb_atlas.size[0]}x{alb_atlas.size[1]})", flush=True)
    print(f"wrote {det_path} ({det_path.stat().st_size / 1024:.1f} KB, {det_atlas.size[0]}x{det_atlas.size[1]})", flush=True)

    (args.out / "index.json").write_text(
        json.dumps({"format": "waterworld.marine-fauna.raw", "version": 2, "source": "tripo-hd-v3.1-ultra", "prototypes": entries}, indent=2) + "\n"
    )
    print(f"wrote {args.out / 'index.json'} ({len(entries)} Tripo HD v3.1 prototypes)", flush=True)

    if args.audit_sheet:
        render_canonical_audit(audited, args.audit_sheet)


if __name__ == "__main__":
    main()
