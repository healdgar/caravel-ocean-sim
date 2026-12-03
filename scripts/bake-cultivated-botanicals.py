#!/usr/bin/env python3
# Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
"""Grows real cultivated Mediterranean/village-croft botanical specimens using forestmodeler
(grapevine, apple, olive, fig) with wood, 3D cupped/folded leaves from leaf_outline, real 3D
hanging fruits from place_fruits + build_fruit_mesh, and full branch skeleton node graphs for
Waterworld's One Continuum WIND baker (scripts/prepare-vineyard-continuum.mjs).

Run with forestmodeler's Python environment:
    /Users/alexwall/dev/forestmodeler/.venv/bin/python scripts/bake-cultivated-botanicals.py \\
        --forestmodeler /Users/alexwall/dev/forestmodeler \\
        --out /tmp/waterworld-cultivated-botanicals
"""

from __future__ import annotations

import argparse
import concurrent.futures
import dataclasses
import hashlib
import json
import math
import pathlib
import struct
import sys
import tempfile
import time
from typing import Any

import numpy as np

MAGIC = 0x43424F54  # 'CBOT'
VERSION = 2

# Must match VINEYARD_SPECIES and VINEYARD_MAT in js/vineyard-continuum.js
SPECIES_ID = {
    'grapevine': 0,
    'apple': 1,
    'olive': 2,
    'fig': 3,
}

MAT = {
    'BARK': 0,
    'STAKE': 1,
    'CANE': 2,
    'BARK_APPLE': 3,
    'BARK_OLIVE': 4,
    'BARK_FIG': 5,
    'LEAF_VINE': 6,
    'LEAF_APPLE': 7,
    'LEAF_OLIVE': 8,
    'LEAF_FIG': 9,
    'GRAPE': 10,
    'APPLE': 11,
    'OLIVE': 12,
    'FIG': 13,
}

SPECIES_MAT = {
    'grapevine': (MAT['BARK'], MAT['LEAF_VINE'], MAT['GRAPE']),
    'apple': (MAT['BARK_APPLE'], MAT['LEAF_APPLE'], MAT['APPLE']),
    'olive': (MAT['BARK_OLIVE'], MAT['LEAF_OLIVE'], MAT['OLIVE']),
    'fig': (MAT['BARK_FIG'], MAT['LEAF_FIG'], MAT['FIG']),
}

VINEYARD_BAY_LENGTH_M = 3.60

# Exact 9 prototype specifications in VINEYARD_TYPES order.
# Grapevine bays mount 3 distinct forestmodeler-grown grapevines along X = [-1.15, 0.0, +1.15]
# onto weathered chestnut trellis stakes and horizontal wires.
# Orchard trees (apple, olive, fig) prune lower bole water-sprouts and drooping skirt tips below
# trunk_clear_y / canopy_floor_y so mature trunks stand cleanly rooted above meadow grass.
PROTOTYPE_SPECS = (
    {'id': 0, 'name': 'vine-a', 'species': 'grapevine', 'bay': True, 'end': False,
     'seeds': (101, 202, 303), 'age': 11, 'target_height': (1.25, 1.46),
     'target_leaves_per_plant': 680, 'max_leaf_boost': 1.45, 'blades_per_organ': 1,
     'target_fruits_per_plant': 7, 'fruit_scale': 1.0, 'wood_budget': 4800,
     'trunk_clear_y': 0.0, 'canopy_floor_y': 0.08},
    {'id': 1, 'name': 'vine-b', 'species': 'grapevine', 'bay': True, 'end': False,
     'seeds': (404, 505, 606), 'age': 11, 'target_height': (1.25, 1.46),
     'target_leaves_per_plant': 680, 'max_leaf_boost': 1.45, 'blades_per_organ': 1,
     'target_fruits_per_plant': 7, 'fruit_scale': 1.0, 'wood_budget': 4800,
     'trunk_clear_y': 0.0, 'canopy_floor_y': 0.08},
    {'id': 2, 'name': 'vine-end', 'species': 'grapevine', 'bay': True, 'end': True,
     'seeds': (707, 808, 909), 'age': 11, 'target_height': (1.25, 1.46),
     'target_leaves_per_plant': 640, 'max_leaf_boost': 1.45, 'blades_per_organ': 1,
     'target_fruits_per_plant': 6, 'fruit_scale': 1.0, 'wood_budget': 4600,
     'trunk_clear_y': 0.0, 'canopy_floor_y': 0.08},
    {'id': 3, 'name': 'apple-a', 'species': 'apple', 'bay': False, 'end': False,
     'seeds': (419,), 'age': 24, 'target_height': (5.4, 6.5),
     'target_leaves_per_plant': 6750, 'max_leaf_boost': 2.0, 'blades_per_organ': 1,
     'target_fruits_per_plant': 112, 'fruit_scale': 1.15, 'wood_budget': 13500,
     'trunk_clear_y': 1.30, 'canopy_floor_y': 0.95},
    {'id': 4, 'name': 'apple-b', 'species': 'apple', 'bay': False, 'end': False,
     'seeds': (207,), 'age': 24, 'target_height': (5.4, 6.5),
     'target_leaves_per_plant': 6750, 'max_leaf_boost': 2.0, 'blades_per_organ': 1,
     'target_fruits_per_plant': 112, 'fruit_scale': 1.15, 'wood_budget': 13500,
     'trunk_clear_y': 1.30, 'canopy_floor_y': 0.95},
    {'id': 5, 'name': 'olive-a', 'species': 'olive', 'bay': False, 'end': False,
     'seeds': (101,), 'age': 31, 'target_height': (5.4, 6.7),
     'target_leaves_per_plant': 3800, 'max_leaf_boost': 2.30, 'blades_per_organ': 3,
     'target_fruits_per_plant': 105, 'fruit_scale': 1.15, 'wood_budget': 14000,
     'trunk_clear_y': 1.25, 'canopy_floor_y': 0.92},
    {'id': 6, 'name': 'olive-b', 'species': 'olive', 'bay': False, 'end': False,
     'seeds': (211,), 'age': 32, 'target_height': (5.4, 6.7),
     'target_leaves_per_plant': 3800, 'max_leaf_boost': 2.30, 'blades_per_organ': 3,
     'target_fruits_per_plant': 105, 'fruit_scale': 1.15, 'wood_budget': 14000,
     'trunk_clear_y': 1.25, 'canopy_floor_y': 0.92},
    {'id': 7, 'name': 'fig-a', 'species': 'fig', 'bay': False, 'end': False,
     'seeds': (101,), 'age': 19, 'target_height': (4.3, 5.4),
     'target_leaves_per_plant': 3800, 'max_leaf_boost': 1.50, 'blades_per_organ': 1,
     'target_fruits_per_plant': 108, 'fruit_scale': 1.18, 'wood_budget': 12500,
     'trunk_clear_y': 0.72, 'canopy_floor_y': 0.68},
    {'id': 8, 'name': 'fig-b', 'species': 'fig', 'bay': False, 'end': False,
     'seeds': (219,), 'age': 20, 'target_height': (4.3, 5.4),
     'target_leaves_per_plant': 3800, 'max_leaf_boost': 1.50, 'blades_per_organ': 1,
     'target_fruits_per_plant': 108, 'fruit_scale': 1.18, 'wood_budget': 12500,
     'trunk_clear_y': 0.72, 'canopy_floor_y': 0.68},
)


def fm_to_ww(pts: np.ndarray) -> np.ndarray:
    """Right-handed rotation from forestmodeler Z-up (x, y, z) to Waterworld Y-up (x, z, -y)."""
    pts = np.asarray(pts, dtype=np.float64)
    out = np.empty_like(pts)
    out[..., 0] = pts[..., 0]
    out[..., 1] = pts[..., 2]
    out[..., 2] = -pts[..., 1]
    return out


def ww_to_fm(pts: np.ndarray) -> np.ndarray:
    """Inverse right-handed rotation from Waterworld Y-up (x, y, z) back to forestmodeler Z-up (x, -z, y)."""
    pts = np.asarray(pts, dtype=np.float64)
    out = np.empty_like(pts)
    out[..., 0] = pts[..., 0]
    out[..., 1] = -pts[..., 2]
    out[..., 2] = pts[..., 1]
    return out


def unit_vecs(v: np.ndarray, fallback=(0.0, 1.0, 0.0)) -> np.ndarray:
    n = np.linalg.norm(v, axis=-1, keepdims=True)
    ok = n > 1e-8
    out = np.where(ok, v / np.maximum(n, 1e-8), np.asarray(fallback, dtype=v.dtype))
    return out


def hash_u32(a: np.ndarray) -> np.ndarray:
    with np.errstate(over='ignore'):
        x = np.asarray(a, dtype=np.uint32)
        x = (x ^ (x >> np.uint32(16))) * np.uint32(0x7FEB352D)
        x = (x ^ (x >> np.uint32(15))) * np.uint32(0x846CA68B)
        return x ^ (x >> np.uint32(16))


def _quad_faces(n_quads: int) -> np.ndarray:
    """Canonical quad triangulation matching third_party/threejs-nanites/dag/leaves.ts: (0,1,2), (0,2,3)."""
    faces = []
    for q in range(n_quads):
        i = q * 4
        faces.append([i, i + 1, i + 2])
        faces.append([i, i + 2, i + 3])
    return np.asarray(faces, dtype=np.int32)


def _load_cutout_aspects(source_dir: pathlib.Path) -> dict[str, float]:
    """Reads MaterialCraft cutoutAspectRatio per species from forestmodeler's genome provenance manifest."""
    defaults = {'grapevine': 1.1196, 'apple': 1.8643, 'olive': 4.0946, 'fig': 1.2304}
    prov_path = source_dir / 'assets' / 'materials' / 'genome_texture_provenance.json'
    if prov_path.is_file():
        try:
            data = json.loads(prov_path.read_text())
            for sp in defaults:
                v = data.get(sp, {}).get('cutoutAspectRatio')
                if isinstance(v, (int, float)) and v > 0.2:
                    defaults[sp] = float(v)
        except Exception:
            pass
    return defaults


def _rot_xyz(yaw_deg: float, pitch_deg: float, roll_deg: float) -> np.ndarray:
    cy, sy = math.cos(math.radians(yaw_deg)), math.sin(math.radians(yaw_deg))
    cp, sp = math.cos(math.radians(pitch_deg)), math.sin(math.radians(pitch_deg))
    cr, sr = math.cos(math.radians(roll_deg)), math.sin(math.radians(roll_deg))
    rz = np.array([[cy, -sy, 0.0], [sy, cy, 0.0], [0.0, 0.0, 1.0]])
    ry = np.array([[cp, 0.0, -sp], [0.0, 1.0, 0.0], [sp, 0.0, cp]])
    rx = np.array([[1.0, 0.0, 0.0], [0.0, cr, -sr], [0.0, sr, cr]])
    return rz @ ry @ rx


def _build_leaf_template(arch, species: str, cutout_aspect: float) -> list[tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray]]:
    """Constructs species-true arched 2-quad (vpl=8, 4 tris) anatomical leaf cutout cards matching
    MaterialCraft's whole-leaf RGBA cutouts and `third_party/threejs-nanites/dag/leaves.ts`.

    Every returned blade is an independent vpl=8 card with:
      - quad 0: [0,1,2,3] = petiole (u=0) -> mid-blade (u=0.5)
      - quad 1: [4,5,6,7] = mid-blade (u=0.5) -> apex (u=1.0)
      - wide = P[1] - P[0], long = P[7] - P[0] (exact match for leaves.ts rounder + alpha-mask Coverage!)
      - UV spans [0,1]x[0,1] with petiole at (0, 0.5) and apex at (1, 0.5), framed to exact `cutout_aspect`.

    For olive (Olea europaea opposite-decussate twiglet), returns 3 fanning individual vpl=8 lanceolate cards
    per sprig node so every single leaf is its own crisp anatomical cutout.
    Returns list of (verts (8,3), norms (8,3), uvs (8,2), along (8,), faces (4,3)).
    """
    # MaterialCraft cutouts frame the specimen across u in [0.025, 0.975] (~95% of card width).
    card_l = float(arch.length) / 0.95
    if species == 'olive':
        card_l *= 1.12  # Slight botanical fullness on delicate 6 cm lanceolate sprigs
    aspect = max(float(cutout_aspect), 0.5)
    half_w = 0.5 * card_l / aspect

    cup = half_w * (0.12 if species == 'olive' else 0.16)
    arch_z = card_l * (0.08 if species == 'olive' else 0.11)
    droop_z = card_l * (0.05 if species == 'olive' else 0.08)

    # Canonical 2-quad length-split arched cutout card facing +Z adaxial skyward.
    # Petiole base center sits at (0, 0, cup) = midpoint(v0, v1).
    base_v = np.asarray([
        [0.0,           +half_w, +cup],
        [0.0,           -half_w, +cup],
        [0.5 * card_l,  -half_w, +arch_z + cup],
        [0.5 * card_l,  +half_w, +arch_z + cup],
        [0.5 * card_l,  +half_w, +arch_z + cup],
        [0.5 * card_l,  -half_w, +arch_z + cup],
        [card_l,        -half_w, -droop_z + cup],
        [card_l,        +half_w, -droop_z + cup],
    ], dtype=np.float64)
    base_n = unit_vecs(np.asarray([
        [-0.14, +0.24, 0.96],
        [-0.14, -0.24, 0.96],
        [+0.04, -0.22, 0.97],
        [+0.04, +0.22, 0.97],
        [+0.04, +0.22, 0.97],
        [+0.04, -0.22, 0.97],
        [+0.28, -0.20, 0.94],
        [+0.28, +0.20, 0.94],
    ], dtype=np.float64), (0.0, 0.0, 1.0))
    base_uv = np.asarray([
        [0.0, 0.0],
        [0.0, 1.0],
        [0.5, 1.0],
        [0.5, 0.0],
        [0.5, 0.0],
        [0.5, 1.0],
        [1.0, 1.0],
        [1.0, 0.0],
    ], dtype=np.float32)
    base_along = np.asarray([0.0, 0.0, 0.5, 0.5, 0.5, 0.5, 1.0, 1.0], dtype=np.float32)
    faces = _quad_faces(2)

    if species == 'olive':
        blades = []
        for yaw_d, pitch_d, roll_d, x_off in (
            (0.0, 8.0, 0.0, 0.0),
            (-48.0, 18.0, 26.0, 0.04 * card_l),
            (+48.0, 14.0, -26.0, 0.04 * card_l),
        ):
            r = _rot_xyz(yaw_d, pitch_d, roll_d)
            v = (base_v @ r.T) + np.array([x_off, 0.0, 0.0])
            n = unit_vecs(base_n @ r.T, (0.0, 0.0, 1.0))
            blades.append((v, n, base_uv.copy(), base_along.copy(), faces))
        return blades

    return [(base_v, base_n, base_uv, base_along, faces)]


def _stratified_thin_organs(organs, target: int, seed: int, max_boost: float = 1.65, blades_per_organ: int = 1):
    """Deterministically thins an OrganArray to at most `target` organs while returning the linear area-conserving scale boost."""
    from gardenplans.organs import OrganArray
    n = len(organs)
    if n <= target or target <= 0:
        return organs, 1.0
    # Deterministic hash sort by organ index so every part of the crown keeps balanced foliage.
    idx = np.arange(n, dtype=np.uint32)
    scores = hash_u32(idx ^ np.uint32(seed * 2654435761 & 0xFFFFFFFF))
    keep = np.sort(np.argpartition(scores, target)[:target])
    eff_blades = max(1, int(blades_per_organ))
    boost = min(max_boost, max(1.0, math.sqrt(n / float(target * eff_blades))))
    return _subset_organs(organs, keep, scale_mult=boost), boost


def _subset_organs(organs, keep: np.ndarray, scale_mult: float = 1.0):
    """Slices an OrganArray by boolean mask or integer index array, optionally scaling organ size."""
    from gardenplans.organs import OrganArray
    kwargs = dict(
        archetype=organs.archetype[keep],
        position=organs.position[keep],
        normal=organs.normal[keep],
        binormal=organs.binormal[keep],
        scale=(organs.scale[keep] * np.float32(scale_mult)).astype(np.float32),
        birth_age=organs.birth_age[keep],
        kind=organs.kind[keep] if organs.kind is not None else None,
        node_index=organs.node_index[keep],
    )
    if hasattr(organs, 'shoot_index') and getattr(organs, 'shoot_index', None) is not None:
        kwargs['shoot_index'] = organs.shoot_index[keep]
    return OrganArray(**kwargs)


def _prune_orchard_skeleton(skel, age_f: float, trunk_clear_y: float, canopy_floor_y: float) -> np.ndarray:
    """Prunes lower-bole water-sprouts and sub-clearance drooping limbs cleanly on the skeleton mask before meshing.

    Keeps the order-0 trunk (and multi-stem fig basal leaders) rooted cleanly at y = 0 while removing any
    order >= 1 lateral leaving the trunk below `trunk_clear_y` or any higher-order branch node drooping
    below `canopy_floor_y` (plus all its descendants), so `build_branch_mesh` emits strictly watertight tapered wood.
    """
    alive = np.asarray(skel.present_mask(age_f), dtype=bool).copy()
    if trunk_clear_y <= 0.0 and canopy_floor_y <= 0.0:
        return alive
    pos_z = np.asarray(skel.nodes.position[:, 2], dtype=np.float64)
    parent = np.asarray(skel.nodes.parent, dtype=np.int64)
    order = np.asarray(skel.nodes.order, dtype=np.int32)
    n = len(alive)
    for i in range(n):
        if not alive[i]:
            continue
        p = int(parent[i])
        if p >= 0 and not alive[p]:
            alive[i] = False
            continue
        if order[i] >= 1:
            if p >= 0 and order[p] == 0 and pos_z[p] < trunk_clear_y:
                alive[i] = False
            elif pos_z[i] < canopy_floor_y:
                alive[i] = False
    # Second pass in case any parent index exceeded child index (defensive for unusual skeletons).
    changed = True
    while changed:
        changed = False
        for i in range(n):
            if alive[i]:
                p = int(parent[i])
                if p >= 0 and not alive[p]:
                    alive[i] = False
                    changed = True
    return alive


def _nearest_wood_with_dist(pts: np.ndarray, wood_pos: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Returns (distances, nearest_wood_vertex_indices) for every 3D point in `pts` (N,3) against `wood_pos` (M,3)."""
    if len(pts) == 0 or len(wood_pos) == 0:
        return np.zeros(len(pts), dtype=np.float64), np.zeros(len(pts), dtype=np.int64)
    from scipy.spatial import cKDTree
    tree = cKDTree(wood_pos)
    dists, idx = tree.query(pts, k=1)
    return np.asarray(dists, dtype=np.float64), np.asarray(idx, dtype=np.int64)


def _nearest_node_ids(pts: np.ndarray, node_pos: np.ndarray) -> np.ndarray:
    """Maps every 3D point in `pts` (N,3) to its nearest skeleton node index in `node_pos` (M,3)."""
    if len(pts) == 0 or len(node_pos) == 0:
        return np.zeros(len(pts), dtype=np.uint32)
    try:
        from scipy.spatial import cKDTree
        tree = cKDTree(node_pos)
        _, idx = tree.query(pts, k=1)
        return idx.astype(np.uint32)
    except Exception:
        # Chunked numpy fallback (zero external deps beyond numpy)
        out = np.empty(len(pts), dtype=np.uint32)
        chunk = 1024
        for s in range(0, len(pts), chunk):
            p = pts[s:s + chunk]
            d2 = np.sum((p[:, None, :] - node_pos[None, :, :]) ** 2, axis=2)
            out[s:s + chunk] = np.argmin(d2, axis=1).astype(np.uint32)
        return out


def _build_tube_mesh(pts: list[list[float]], radii: list[float], sides: int,
                     mat_id: int, tone: float, cap_end: bool = False) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """Builds a closed physical 3D tapered tube in Waterworld Y-up space with seamless cylindrical UVs (u=0..1, v along arc)."""
    n_seg = len(pts) - 1
    rings = []
    ring_norms = []
    arc_v = [0.0]
    for s in range(1, n_seg + 1):
        arc_v.append(arc_v[-1] + float(np.linalg.norm(np.asarray(pts[s]) - np.asarray(pts[s - 1]))))
    prev_u = None
    cols = sides + 1  # Duplicate seam column (k == sides -> u = 1.0) so bark wraps with zero seam smear.
    for s in range(n_seg + 1):
        p = np.asarray(pts[s], dtype=np.float64)
        p_prev = np.asarray(pts[max(0, s - 1)], dtype=np.float64)
        p_next = np.asarray(pts[min(n_seg, s + 1)], dtype=np.float64)
        tan = p_next - p_prev
        tan /= max(np.linalg.norm(tan), 1e-8)
        if prev_u is not None:
            u = prev_u - tan * float(np.dot(prev_u, tan))
            u /= max(np.linalg.norm(u), 1e-8)
        else:
            ref = np.array([0.0, 1.0, 0.0]) if abs(tan[1]) < 0.92 else np.array([1.0, 0.0, 0.0])
            u = np.cross(ref, tan)
            u /= max(np.linalg.norm(u), 1e-8)
        prev_u = u
        v = np.cross(tan, u)
        r = float(radii[s])
        ring, norms = [], []
        for k in range(cols):
            ang = ((k % sides) / float(sides)) * 2.0 * math.pi
            n = u * math.cos(ang) + v * math.sin(ang)
            ring.append(p + n * r)
            norms.append(n)
        rings.append(ring)
        ring_norms.append(norms)

    verts, norms, uvs, attrs, faces = [], [], [], [], []
    v_scale = 2.2
    for s in range(n_seg + 1):
        ao = max(0.32, min(0.95, 0.44 + 0.46 * max(pts[s][1], 0.0) * 0.38))
        vv = arc_v[s] * v_scale
        for k in range(cols):
            verts.append(rings[s][k])
            norms.append(ring_norms[s][k])
            uvs.append([k / float(sides), vv])
            attrs.append([ao, tone, 0.5, radii[s]])
    for s in range(n_seg):
        b0 = s * cols
        b1 = (s + 1) * cols
        for k in range(sides):
            faces.append([b0 + k, b0 + k + 1, b1 + k + 1])
            faces.append([b0 + k, b1 + k + 1, b1 + k])
    if cap_end:
        tip = np.asarray(pts[n_seg], dtype=np.float64)
        tan = tip - np.asarray(pts[n_seg - 1], dtype=np.float64)
        tan /= max(np.linalg.norm(tan), 1e-8)
        tip_idx = len(verts)
        verts.append(tip)
        norms.append(tan)
        uvs.append([0.5, arc_v[n_seg] * v_scale + 0.08])
        attrs.append([0.82, tone, 0.7, radii[n_seg]])
        b_end = n_seg * cols
        for k in range(sides):
            faces.append([b_end + k, b_end + k + 1, tip_idx])

    v_arr = np.asarray(verts, dtype=np.float64)
    n_arr = np.asarray(norms, dtype=np.float64)
    uv_arr = np.asarray(uvs, dtype=np.float32)
    a_arr = np.asarray(attrs, dtype=np.float32)
    meta = np.zeros((len(v_arr), 2), dtype=np.uint32)
    meta[:, 0] = mat_id
    meta[:, 1] = 0  # Trellis stakes & wires anchor to skeleton node 0 (rigid bone 0!)
    f_arr = np.asarray(faces, dtype=np.uint32)
    return v_arr, n_arr, uv_arr, a_arr, meta, f_arr


def _fix_uv_wrap_seam(pos: np.ndarray, nrm: np.ndarray, uv: np.ndarray, idx: np.ndarray,
                      node_raw: np.ndarray | None) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray | None]:
    """Duplicates wrap-seam vertices (u < 0.25 -> u + 1.0) on spherical fruit triangles that straddle the u=1/0 seam."""
    if len(idx) == 0 or len(uv) == 0:
        return pos, nrm, uv, idx, node_raw
    tri_u = uv[idx, 0]
    seam_tris = np.flatnonzero((tri_u.max(axis=1) - tri_u.min(axis=1)) > 0.5)
    if len(seam_tris) == 0:
        return pos, nrm, uv, idx, node_raw
    idx_out = idx.copy()
    dup_map: dict[int, int] = {}
    extra_pos, extra_nrm, extra_uv, extra_node = [], [], [], []
    base = len(pos)
    for t in seam_tris:
        for k in range(3):
            v = int(idx_out[t, k])
            if uv[v, 0] < 0.25:
                nv = dup_map.get(v)
                if nv is None:
                    nv = base + len(extra_pos)
                    dup_map[v] = nv
                    extra_pos.append(pos[v])
                    extra_nrm.append(nrm[v])
                    extra_uv.append([uv[v, 0] + 1.0, uv[v, 1]])
                    if node_raw is not None:
                        extra_node.append(node_raw[v])
                idx_out[t, k] = nv
    if not extra_pos:
        return pos, nrm, uv, idx_out, node_raw
    return (
        np.vstack([pos, np.asarray(extra_pos, dtype=pos.dtype)]),
        np.vstack([nrm, np.asarray(extra_nrm, dtype=nrm.dtype)]),
        np.vstack([uv, np.asarray(extra_uv, dtype=uv.dtype)]),
        idx_out,
        None if node_raw is None else np.concatenate([node_raw, np.asarray(extra_node, dtype=node_raw.dtype)]),
    )


def _build_trellis_hardware(variant: int, is_end: bool):
    """Builds weathered chestnut trellis stakes, diagonal end-post brace, and horizontal catch wires."""
    half_bay = VINEYARD_BAY_LENGTH_M * 0.5
    h = float(hash_u32(np.uint32(variant * 7919 + 17)) & np.uint32(65535)) / 65535.0
    stake_tone = 0.28 + 0.44 * h
    parts = []
    if is_end:
        px = half_bay - 0.08
        lean = 0.055
        parts.append(_build_tube_mesh(
            [[px - 0.02, -0.24, 0.0], [px + lean * 0.4, 0.62, 0.01], [px + lean, 1.46, 0.02]],
            [0.056, 0.050, 0.044], 5, MAT['STAKE'], stake_tone, cap_end=True,
        ))
        parts.append(_build_tube_mesh(
            [[px - 0.02, 1.04, 0.0], [px - 0.42, 0.42, 0.0], [px - 0.82, -0.22, 0.0]],
            [0.032, 0.034, 0.036], 5, MAT['STAKE'], stake_tone * 0.9, cap_end=False,
        ))
    else:
        sx = -half_bay + 0.05
        tx = (h - 0.5) * 0.04
        tz = ((h * 3.7 % 1.0) - 0.5) * 0.04
        parts.append(_build_tube_mesh(
            [[sx, -0.22, 0.0], [sx + tx * 0.5, 0.58, tz * 0.5], [sx + tx, 1.38 + (h - 0.5) * 0.08, tz]],
            [0.042, 0.037, 0.031], 5, MAT['STAKE'], stake_tone, cap_end=True,
        ))
    rail_end = half_bay - 0.06 if is_end else half_bay
    for ry in (0.54, 0.96):
        parts.append(_build_tube_mesh(
            [[-half_bay, ry, 0.0], [0.0, ry + 0.008, 0.0], [rail_end, ry, 0.0]],
            [0.008, 0.0075, 0.008], 3, MAT['STAKE'], stake_tone * 0.72, cap_end=False,
        ))
    vs, ns, uvs, ats, ms, fs = [], [], [], [], [], []
    v_off = 0
    for v, n, uv, a, m, f in parts:
        vs.append(v)
        ns.append(n)
        uvs.append(uv)
        ats.append(a)
        ms.append(m)
        fs.append(f + v_off)
        v_off += len(v)
    return (
        np.vstack(vs),
        np.vstack(ns),
        np.vstack(uvs),
        np.vstack(ats),
        np.vstack(ms),
        np.vstack(fs),
    )


def _trellis_train_points(pts: np.ndarray, cos_a: float, sin_a: float, scale: float, mount_x: float,
                          x_clip_min: float, x_clip_max: float) -> np.ndarray:
    """Smooth C^1 physical trellis training transform applied identically to wood, leaves, fruits, and skeleton nodes:
    1) Rigid Y rotation aligning the vine's widest cordon spread axis along +/-X.
    2) Metric scaling to target trellis height (~1.30-1.45 m).
    3) Smooth catch-wire tucking on branches above 0.35 m so canes run along the hedgerow without blocking the 2.35 m alley.
    4) Shift to mount_x along the 3.60 m bay.
    """
    if len(pts) == 0:
        return pts.copy()
    x = (pts[:, 0] * cos_a - pts[:, 2] * sin_a) * scale
    y = pts[:, 1] * scale
    z = (pts[:, 0] * sin_a + pts[:, 2] * cos_a) * scale
    # Softly tuck lateral canes above y = 0.20 m into the trellis catch-wire plane (|z| <= 0.42 m)
    # so adjacent 2.35 m vineyard hedgerows keep crisp sunlit alleys without blocking footsteps.
    t = np.clip((y - 0.16) / 0.28, 0.0, 1.0)
    t = t * t * (3.0 - 2.0 * t)
    z_max = 0.42
    z_tucked = z_max * np.tanh(z / z_max)
    z_out = z + (z_tucked - z) * t
    # Gently stretch tucked lateral reach slightly along +/-X so cordon arms interweave seamlessly across adjacent vines.
    x_out = x * (1.0 + 0.18 * t) + mount_x
    x_out = np.clip(x_out, x_clip_min, x_clip_max)
    return np.column_stack([x_out, y, z_out])


def _grow_single_specimen(source_str: str, species: str, seed: int, age: int,
                          wood_budget: int, target_leaves: int, max_leaf_boost: float, blades_per_organ: int,
                          target_fruits: int, fruit_scale: float, trunk_clear_y: float, canopy_floor_y: float,
                          latitude: float = 39.0) -> dict[str, Any]:
    """Grows one real specimen in forestmodeler and extracts Y-up wood, cupped 3D leaves, 3D fruits, and skeleton."""
    if source_str not in sys.path:
        sys.path.insert(0, source_str)
    from scipy.spatial import cKDTree
    from gardenplans.grow_colonize import ColonizingGrower
    from gardenplans.light import Environment
    from gardenplans.lod import prune_by_radius
    from gardenplans.mesh import Tessellation, build_branch_mesh, build_fruit_mesh, build_wound_mesh, concat
    from gardenplans.organs import place_fruits, place_leaves
    from gardenplans.plan import SPECIES
    from gardenplans.scenery import _measure_grown
    from gardenplans.sky import SkyModel

    t0 = time.perf_counter()
    if species not in SPECIES:
        raise RuntimeError(f'SPECIES[{species!r}] not found in {source_str}/gardenplans/plan.py')
    plan = dataclasses.replace(
        SPECIES[species](seed),
        growth_cycles=age,
        background_mortality=0.0,
        senescent_mortality=0.0,
    )
    env = Environment(extinction=plan.light_extinction, sky=SkyModel(latitude=latitude))
    grower = ColonizingGrower(
        plan,
        env,
        checkpoints=(float(age),),
        steps_per_cycle=2,
        resolution=1.0,
    )
    grower.grow()
    h, cr, dbh, basal = _measure_grown(grower, float(age))
    skel = grower.skeleton
    age_f = float(age)
    is_orchard = species in ('apple', 'olive', 'fig')

    # Clean orchard clearance pruning on the skeleton mask BEFORE meshing so trunks stand clear above grass
    # and every surviving limb is a strictly watertight tapered tube with zero chopped-off branch stubs.
    alive = _prune_orchard_skeleton(skel, age_f, trunk_clear_y, canopy_floor_y) if is_orchard else np.asarray(skel.present_mask(age_f), dtype=bool)
    alive_idx = np.flatnonzero(alive)
    old_to_new = np.full(len(skel.nodes.parent), -1, dtype=np.int32)
    old_to_new[alive_idx] = np.arange(len(alive_idx), dtype=np.int32)

    node_pos_fm = np.asarray(skel.nodes.position[alive_idx], dtype=np.float64)
    node_pos_ww = fm_to_ww(node_pos_fm)
    raw_parent = np.asarray(skel.nodes.parent[alive_idx], dtype=np.int32)
    node_parent = np.where(raw_parent >= 0, old_to_new[np.maximum(raw_parent, 0)], -1).astype(np.int32)
    node_order = np.asarray(skel.nodes.order[alive_idx], dtype=np.int32)
    if age_f in skel.radius_at:
        raw_rad = np.asarray(skel.radius_at[age_f], dtype=np.float32)
    elif skel.radius_at:
        closest_age = min(skel.radius_at.keys(), key=lambda a: abs(a - age_f))
        raw_rad = np.asarray(skel.radius_at[closest_age], dtype=np.float32)
    else:
        raw_rad = np.full(len(skel.nodes.parent), plan.tip_radius, dtype=np.float32)
    node_rad = raw_rad[alive_idx].astype(np.float32)

    # 1. Real forestmodeler wood mesh built on the orchard-pruned skeleton mask.
    # Straighten straight internode runs first (preserving every outer twig tip!), falling back to gentle radius
    # pruning only if straightening alone still exceeds wood_budget.
    uv_u_scale = 2.8 if species == 'grapevine' else 1.6
    uv_v_scale = 2.6 if species == 'grapevine' else 1.4
    tess = Tessellation(
        radial_base=7, radial_falloff=0.72, radial_min=4, radial_error=0.008, radial_max=14,
        u_scale=uv_u_scale, v_scale=uv_v_scale,
    )
    root_got = getattr(grower, 'roots_at', {}).get(age_f)
    if root_got is None and getattr(grower, 'roots', None) is not None:
        root_got = (grower.roots, grower.root_radius, grower.root_cloud)
    root_azimuths = getattr(root_got[0], 'root_azimuths', None) if root_got is not None else None
    root_flare = getattr(root_got[0], 'realized_flare', None) if root_got is not None else None
    if root_flare is None:
        root_flare = getattr(grower, 'realized_flare', None)

    def _build_wood(mask_arr: np.ndarray, straighten: float):
        living = build_branch_mesh(
            skel, age_f, plan.pipe_exponent, plan.tip_radius, tess=tess,
            radius=raw_rad, alive=mask_arr, straighten=straighten,
            root_azimuths=root_azimuths, root_flare=root_flare,
        )
        wounds = build_wound_mesh(skel, age_f, raw_rad, ring_width=plan.wood.max_ring_width, tess=tess, alive=mask_arr)
        return concat(living, wounds) if len(wounds.faces) else living

    st = 0.02
    wood_mesh = _build_wood(alive, st)
    if len(wood_mesh.faces) > wood_budget:
        st = 0.08
        for _ in range(12):
            wood_mesh = _build_wood(alive, st)
            if len(wood_mesh.faces) <= wood_budget:
                break
            st *= 1.45
    if len(wood_mesh.faces) > wood_budget:
        lo_r, hi_r = 0.0, max(float(basal) * 0.25, 0.025)
        best_mesh = wood_mesh
        for _ in range(7):
            mid_r = 0.5 * (lo_r + hi_r)
            k_mask = alive & np.asarray(prune_by_radius(skel, age_f, raw_rad, mid_r), dtype=bool)
            trial = _build_wood(k_mask, st)
            if len(trial.faces) <= wood_budget:
                best_mesh, hi_r = trial, mid_r
            else:
                lo_r = mid_r
        wood_mesh = best_mesh

    bark_mat, leaf_mat, fruit_mat = SPECIES_MAT[species]
    wood_pos = fm_to_ww(wood_mesh.vertices)
    wood_nrm = unit_vecs(fm_to_ww(wood_mesh.normals))
    wood_uv = np.asarray(wood_mesh.uvs, dtype=np.float32) if getattr(wood_mesh, 'uvs', None) is not None and len(wood_mesh.uvs) == len(wood_pos) else np.zeros((len(wood_pos), 2), dtype=np.float32)
    wood_idx = np.asarray(wood_mesh.faces, dtype=np.uint32)
    if is_orchard and len(wood_pos):
        # Keep root collar cleanly seated near y = 0 (at most -0.04 m on flared collar foot only).
        r_xz = np.hypot(wood_pos[:, 0], wood_pos[:, 2])
        collar = r_xz < max(basal * 2.4, 0.35)
        wood_pos[collar, 1] = np.maximum(wood_pos[collar, 1], -0.04)
        wood_pos[~collar, 1] = np.maximum(wood_pos[~collar, 1], canopy_floor_y - 0.05)

    wood_nodes = _nearest_node_ids(wood_pos, node_pos_ww)
    wood_h_norm = np.clip(wood_pos[:, 1] / max(h, 0.5), 0.0, 1.0)
    wood_r = node_rad[np.minimum(wood_nodes, max(0, len(node_rad) - 1))]
    wood_ord = node_order[np.minimum(wood_nodes, max(0, len(node_order) - 1))]
    wood_mats = np.full(len(wood_pos), bark_mat, dtype=np.uint32)
    if species == 'grapevine':
        # Young outer canes & shoots (higher branch order / thinner shoots above cordon height) use CANE material.
        is_cane = (wood_ord >= 2) & (wood_pos[:, 1] >= 0.45) & (wood_r < 0.016)
        wood_mats[is_cane] = MAT['CANE']
    wood_tone = 0.25 + 0.55 * (hash_u32(wood_nodes ^ np.uint32(seed)).astype(np.float32) / 4294967295.0)
    wood_ao = np.clip(0.36 + 0.54 * wood_h_norm, 0.25, 0.96).astype(np.float32)
    wood_exp = np.clip(0.30 + 0.65 * wood_h_norm, 0.15, 1.0).astype(np.float32)
    wood_attr = np.column_stack([wood_ao, wood_tone, wood_exp, wood_r]).astype(np.float32)
    wood_meta = np.column_stack([wood_mats, wood_nodes]).astype(np.uint32)

    # 2. Real forestmodeler placed leaves -> cupped/folded 3D botanical silhouette blades with strict physical twig attachment.
    raw_leaves_all = place_leaves(skel, age_f, plan, env=grower.env)
    n_raw_leaves = len(raw_leaves_all)
    if n_raw_leaves > 0:
        ln_ok = (raw_leaves_all.node_index >= 0) & (raw_leaves_all.node_index < len(alive))
        keep_raw = np.zeros(n_raw_leaves, dtype=bool)
        keep_raw[ln_ok] = alive[raw_leaves_all.node_index[ln_ok]]
        if is_orchard:
            raw_y = np.asarray(raw_leaves_all.position[:, 2], dtype=np.float64)
            keep_raw &= raw_y >= (canopy_floor_y + 0.08)
        else:
            raw_y = np.asarray(raw_leaves_all.position[:, 2], dtype=np.float64)
            keep_raw &= raw_y >= canopy_floor_y
        elig_leaves = _subset_organs(raw_leaves_all, keep_raw)
    else:
        elig_leaves = raw_leaves_all

    leaves_org, leaf_boost = _stratified_thin_organs(
        elig_leaves, target_leaves, seed + 19, max_boost=max_leaf_boost, blades_per_organ=blades_per_organ,
    )
    if len(leaves_org) > 0 and len(wood_pos) > 0:
        # Filter outlier leaves whose parent twig did not survive wood meshing, remove isolated floating strays,
        # and smoothly seat every surviving leaf petiole within <= 0.095 m of real meshed wood.
        pet_ww = fm_to_ww(leaves_org.position)
        dists, w_idx = _nearest_wood_with_dist(pet_ww, wood_pos)
        max_attach_raw = 0.36 if is_orchard else 0.24
        keep_l = dists <= max_attach_raw
        if is_orchard and int(keep_l.sum()) > 16:
            sub_idx = np.flatnonzero(keep_l)
            ltree = cKDTree(pet_ww[sub_idx])
            nbr_counts = np.asarray([len(nb) for nb in ltree.query_ball_point(pet_ww[sub_idx], 0.55)], dtype=np.int32)
            keep_l[sub_idx] = nbr_counts >= 3
        if not np.all(keep_l):
            leaves_org = _subset_organs(leaves_org, keep_l)
            pet_ww = pet_ww[keep_l]
            dists = dists[keep_l]
            w_idx = w_idx[keep_l]
        if len(leaves_org) > 0:
            over = dists > 0.072
            if np.any(over):
                anchor = wood_pos[w_idx[over]]
                delta = pet_ww[over] - anchor
                d_safe = np.maximum(dists[over, None], 1e-8)
                d_new = 0.072 + 0.022 * np.tanh((dists[over] - 0.072) / 0.14)
                pet_ww[over] = anchor + (delta / d_safe) * d_new[:, None]
            if is_orchard:
                # Re-verify seated petiole still clears canopy floor cleanly.
                hi_ok = pet_ww[:, 1] >= (canopy_floor_y + 0.05)
                if not np.all(hi_ok):
                    leaves_org = _subset_organs(leaves_org, hi_ok)
                    pet_ww = pet_ww[hi_ok]
                    w_idx = w_idx[hi_ok]
                    over = over[hi_ok]
            leaves_org = dataclasses.replace(leaves_org, position=ww_to_fm(pet_ww).astype(np.float32))
            seated_wood_nodes = wood_nodes[w_idx]
            seated_over = over
        else:
            seated_wood_nodes = np.zeros(0, dtype=np.uint32)
            seated_over = np.zeros(0, dtype=bool)
    else:
        seated_wood_nodes = np.zeros(0, dtype=np.uint32)
        seated_over = np.zeros(0, dtype=bool)

    n_leaves = len(leaves_org)
    cutout_aspects = _load_cutout_aspects(pathlib.Path(source_str))
    cutout_aspect = cutout_aspects.get(species, float(plan.leaves[0].aspect_ratio))
    templates = [_build_leaf_template(arch, species, cutout_aspect) for arch in plan.leaves]
    leaf_vpl = 8

    leaf_pos_list, leaf_nrm_list, leaf_uv_list, leaf_attr_list, leaf_meta_list, leaf_idx_list = [], [], [], [], [], []
    leaf_v_off = 0
    leaf_id_cur = 0
    crown_center_ww = fm_to_ww(leaves_org.position).mean(axis=0) if n_leaves > 0 else np.array([0.0, h * 0.6, 0.0])
    crown_rad = max(float(np.linalg.norm(fm_to_ww(leaves_org.position) - crown_center_ww, axis=1).max()), 0.35) if n_leaves > 0 else 1.0

    # Query light exposure per leaf from forestmodeler's real Environment.lit_at when available.
    if n_leaves > 0 and hasattr(grower.env, 'lit_at'):
        try:
            lit_vals = np.clip(np.asarray(grower.env.lit_at(leaves_org.position), dtype=np.float32), 0.0, 1.0)
        except Exception:
            lit_vals = np.full(n_leaves, 0.65, dtype=np.float32)
    else:
        lit_vals = np.full(n_leaves, 0.65, dtype=np.float32)

    min_leaf_vert_y = (canopy_floor_y - 0.14) if is_orchard else 0.02
    kept_leaf_count = 0

    for a_id, blade_list in enumerate(templates):
        sel_base = np.flatnonzero(leaves_org.archetype == a_id)
        if len(sel_base) == 0:
            continue
        f_base = unit_vecs(leaves_org.normal[sel_base].astype(np.float64), (1.0, 0.0, 0.0))
        b_base = leaves_org.binormal[sel_base].astype(np.float64)
        n_base = unit_vecs(np.cross(f_base, b_base), (0.0, 0.0, 1.0))
        # Present adaxial leaf face skyward (matches forestmodeler build_leaf_mesh).
        n_base[n_base[:, 2] < 0.0] *= -1.0
        b_base = unit_vecs(np.cross(n_base, f_base), (0.0, 1.0, 0.0))
        sc_base = leaves_org.scale[sel_base].astype(np.float64)[:, None, None]
        pos_base = leaves_org.position[sel_base].astype(np.float64)[:, None, :]

        for b_idx, (tv, tn, tuv, ta, tf_faces) in enumerate(blade_list):
            sel = sel_base
            local = tv[None, :, :] * sc_base
            world_fm = (local[:, :, 0:1] * f_base[:, None, :]
                        + local[:, :, 1:2] * b_base[:, None, :]
                        + local[:, :, 2:3] * n_base[:, None, :]) + pos_base
            wnorm_fm = (tn[None, :, 0:1] * f_base[:, None, :]
                        + tn[None, :, 1:2] * b_base[:, None, :]
                        + tn[None, :, 2:3] * n_base[:, None, :])

            # Drop any individual leaf whose lowest blade vertex dips below clearance floor.
            world_ww_3d = fm_to_ww(world_fm)
            vert_ok = world_ww_3d[:, :, 1].min(axis=1) >= min_leaf_vert_y
            if not np.all(vert_ok):
                sel = sel[vert_ok]
                world_ww_3d = world_ww_3d[vert_ok]
                wnorm_fm = wnorm_fm[vert_ok]
                if len(sel) == 0:
                    continue

            m, nv = world_ww_3d.shape[0], world_ww_3d.shape[1]
            kept_leaf_count += m
            wpos_ww = world_ww_3d.reshape(-1, 3)
            wnrm_ww = unit_vecs(fm_to_ww(wnorm_fm.reshape(-1, 3)))
            wuv = np.tile(tuv, (m, 1)).astype(np.float32)

            orig_nodes = leaves_org.node_index[sel]
            mapped_nodes = np.where((orig_nodes >= 0) & (orig_nodes < len(old_to_new)),
                                    old_to_new[np.clip(orig_nodes, 0, len(old_to_new) - 1)], -1)
            if len(seated_wood_nodes) == n_leaves:
                over_sel = seated_over[sel]
                mapped_nodes[over_sel] = seated_wood_nodes[sel[over_sel]].astype(np.int32)
            bad = mapped_nodes < 0
            if np.any(bad):
                mapped_nodes[bad] = _nearest_node_ids(fm_to_ww(leaves_org.position[sel][bad]), node_pos_ww)
            node_rep = np.repeat(mapped_nodes.astype(np.uint32), nv)
            leaf_ids = np.arange(leaf_id_cur, leaf_id_cur + m, dtype=np.uint32)
            leaf_id_cur += m
            leaf_id_rep = np.repeat(leaf_ids, nv)
            mat_rep = np.full(m * nv, leaf_mat, dtype=np.uint32)

            # Compute rich botanical AO & tone combining forestmodeler light + radial crown depth.
            cent_ww = fm_to_ww(leaves_org.position[sel])
            radial = np.clip(np.linalg.norm(cent_ww - crown_center_ww[None, :], axis=1) / crown_rad, 0.0, 1.0)
            h_frac = np.clip((cent_ww[:, 1] - max(0.0, node_pos_ww[:, 1].min())) / max(h, 0.5), 0.0, 1.0)
            l_exp = lit_vals[sel]
            rnd = (hash_u32((sel.astype(np.uint32) * np.uint32(3) + np.uint32(b_idx)) ^ np.uint32(seed * 31 + 7)) & np.uint32(65535)).astype(np.float32) / 65535.0
            ao_leaf = np.clip(0.24 + 0.44 * radial + 0.32 * l_exp, 0.16, 1.0)
            tone_leaf = np.clip(0.14 + 0.42 * h_frac + 0.24 * l_exp + 0.24 * rnd, 0.0, 1.0)
            ao_rep = np.repeat(ao_leaf, nv) * np.tile(0.88 + 0.14 * ta, m)
            tone_rep = np.repeat(tone_leaf, nv)
            exp_rep = np.repeat(l_exp, nv)
            along_rep = np.tile(ta.astype(np.float32), m)

            leaf_pos_list.append(wpos_ww)
            leaf_nrm_list.append(wnrm_ww)
            leaf_uv_list.append(wuv)
            leaf_attr_list.append(np.column_stack([np.clip(ao_rep, 0.1, 1.0), tone_rep, exp_rep, along_rep]).astype(np.float32))
            leaf_meta_list.append(np.column_stack([mat_rep, node_rep, leaf_id_rep]).astype(np.uint32))
            leaf_idx_list.append((tf_faces[None, :, :] + (np.arange(m, dtype=np.uint32) * nv)[:, None, None]).reshape(-1, 3) + leaf_v_off)
            leaf_v_off += m * nv

    if leaf_pos_list:
        leaf_pos = np.vstack(leaf_pos_list)
        leaf_nrm = np.vstack(leaf_nrm_list)
        leaf_uv = np.vstack(leaf_uv_list).astype(np.float32)
        leaf_attr = np.vstack(leaf_attr_list)
        leaf_meta = np.vstack(leaf_meta_list)
        leaf_idx = np.vstack(leaf_idx_list).astype(np.uint32)
    else:
        leaf_pos = np.zeros((0, 3), dtype=np.float64)
        leaf_nrm = np.zeros((0, 3), dtype=np.float64)
        leaf_uv = np.zeros((0, 2), dtype=np.float32)
        leaf_attr = np.zeros((0, 4), dtype=np.float32)
        leaf_meta = np.zeros((0, 3), dtype=np.uint32)
        leaf_idx = np.zeros((0, 3), dtype=np.uint32)

    # 3. Real 3D hanging fruits from forestmodeler place_fruits + build_fruit_mesh!
    fruit_pos = np.zeros((0, 3), dtype=np.float64)
    fruit_nrm = np.zeros((0, 3), dtype=np.float64)
    fruit_uv = np.zeros((0, 2), dtype=np.float32)
    fruit_attr = np.zeros((0, 4), dtype=np.float32)
    fruit_meta = np.zeros((0, 2), dtype=np.uint32)
    fruit_idx = np.zeros((0, 3), dtype=np.uint32)
    n_fruits_raw = 0
    n_fruits_kept = 0

    if getattr(plan, 'fruit', None) is not None:
        ripe_season = float(plan.fruit.fruit_ripe_day) / 365.0
        seed_crop = getattr(grower, 'seed_crop', None)
        raw_fruits = place_fruits(skel, age_f, plan, seed_crop=seed_crop, env=grower.env, season=ripe_season)
        n_fruits_raw = len(raw_fruits)
        if n_fruits_raw > 0:
            fn_ok = (raw_fruits.node_index >= 0) & (raw_fruits.node_index < len(alive))
            keep_f = np.zeros(n_fruits_raw, dtype=bool)
            keep_f[fn_ok] = alive[raw_fruits.node_index[fn_ok]]
            fruit_hang_margin = 0.24 if species == 'grapevine' else 0.16
            keep_f &= np.asarray(raw_fruits.position[:, 2], dtype=np.float64) >= (canopy_floor_y + fruit_hang_margin)
            elig_fruits = _subset_organs(raw_fruits, keep_f)
            if len(elig_fruits) > 0 and len(wood_pos) > 0:
                f_ww = fm_to_ww(elig_fruits.position)
                fdists, fw_idx = _nearest_wood_with_dist(f_ww, wood_pos)
                f_att = fdists <= 0.30
                if not np.all(f_att):
                    elig_fruits = _subset_organs(elig_fruits, f_att)
                    f_ww = f_ww[f_att]
                    fdists = fdists[f_att]
                    fw_idx = fw_idx[f_att]
                if len(elig_fruits) > 0:
                    f_over = fdists > 0.055
                    if np.any(f_over):
                        f_anc = wood_pos[fw_idx[f_over]]
                        f_del = f_ww[f_over] - f_anc
                        f_ww[f_over] = f_anc + (f_del / np.maximum(fdists[f_over, None], 1e-8)) * 0.055
                    # Keep seated fruits safely above clearance floor.
                    f_hi = f_ww[:, 1] >= (canopy_floor_y + fruit_hang_margin * 0.8)
                    if not np.all(f_hi):
                        elig_fruits = _subset_organs(elig_fruits, f_hi)
                        f_ww = f_ww[f_hi]
                    if len(elig_fruits) > 0:
                        elig_fruits = dataclasses.replace(elig_fruits, position=ww_to_fm(f_ww).astype(np.float32))
            if len(elig_fruits) > 0:
                fruits_org, _ = _stratified_thin_organs(elig_fruits, target_fruits, seed + 97, max_boost=1.0)
                if abs(fruit_scale - 1.0) > 1e-4:
                    fruits_org = dataclasses.replace(
                        fruits_org, scale=(fruits_org.scale * np.float32(fruit_scale)).astype(np.float32),
                    )
                n_fruits_kept = len(fruits_org)
                # Keep compact crisp 3D berry clusters / pomes / drupes / figs within atlas budget.
                if plan.fruit.shape == 'berry_cluster':
                    seg, rngs = 5, 3
                elif plan.fruit.shape == 'drupe':
                    seg, rngs = 4, 3
                else:
                    seg, rngs = 7, 5
                f_res = build_fruit_mesh(fruits_org, plan, season=ripe_season, env=grower.env, segments=seg, rings=rngs)
                f_mesh = f_res[0] if isinstance(f_res, tuple) else f_res
                if len(f_mesh.faces) > 0:
                    fruit_pos = fm_to_ww(f_mesh.vertices)
                    fruit_nrm = unit_vecs(fm_to_ww(f_mesh.normals))
                    fruit_idx = np.asarray(f_mesh.faces, dtype=np.uint32)
                    raw_f_uv = (np.asarray(f_mesh.uvs, dtype=np.float32)
                                if getattr(f_mesh, 'uvs', None) is not None and len(f_mesh.uvs) == len(fruit_pos)
                                else np.zeros((len(fruit_pos), 2), dtype=np.float32))
                    f_node_raw = getattr(f_mesh, 'node_index', None)
                    if f_node_raw is None:
                        try:
                            from gardenplans.mesh import fruit_node_indices
                            f_node_raw = fruit_node_indices(f_mesh)
                        except Exception:
                            f_node_raw = None
                    if f_node_raw is not None and len(f_node_raw) != len(fruit_pos):
                        f_node_raw = None
                    fruit_pos, fruit_nrm, fruit_uv, fruit_idx, f_node_raw = _fix_uv_wrap_seam(
                        fruit_pos, fruit_nrm, raw_f_uv, fruit_idx,
                        None if f_node_raw is None else np.asarray(f_node_raw, dtype=np.int32),
                    )
                    if f_node_raw is not None and len(f_node_raw) == len(fruit_pos):
                        fn_arr = np.asarray(f_node_raw, dtype=np.int32)
                        mapped = np.where((fn_arr >= 0) & (fn_arr < len(old_to_new)),
                                          old_to_new[np.clip(fn_arr, 0, len(old_to_new) - 1)], -1)
                        bad = mapped < 0
                        if np.any(bad):
                            mapped[bad] = _nearest_node_ids(fruit_pos[bad], node_pos_ww)
                        fruit_nodes = mapped.astype(np.uint32)
                    else:
                        fruit_nodes = _nearest_node_ids(fruit_pos, node_pos_ww)

                    # Sunward cheek blush exposure: combine outward/upward normal + canopy position.
                    radial_f = np.clip(np.linalg.norm(fruit_pos - crown_center_ww[None, :], axis=1) / crown_rad, 0.0, 1.0)
                    sun_dir = np.array([0.45, 0.78, 0.42])
                    sun_dir /= np.linalg.norm(sun_dir)
                    cheek = np.clip(np.dot(fruit_nrm, sun_dir) * 0.5 + 0.5, 0.0, 1.0)
                    f_exp = np.clip(0.25 + 0.45 * radial_f + 0.38 * cheek, 0.0, 1.0).astype(np.float32)
                    f_ao = np.clip(0.42 + 0.48 * radial_f + 0.14 * np.clip(fruit_nrm[:, 1], -0.5, 1.0), 0.25, 1.0).astype(np.float32)
                    f_tone = (hash_u32(fruit_nodes ^ np.uint32(seed * 53 + 11)) & np.uint32(65535)).astype(np.float32) / 65535.0
                    fruit_attr = np.column_stack([f_ao, f_tone, f_exp, np.zeros(len(fruit_pos), dtype=np.float32)]).astype(np.float32)
                    fruit_meta = np.column_stack([np.full(len(fruit_pos), fruit_mat, dtype=np.uint32), fruit_nodes]).astype(np.uint32)

    dt = time.perf_counter() - t0
    return {
        'species': species,
        'seed': seed,
        'age': age,
        'height': float(h),
        'crown_radius': float(cr),
        'dbh_cm': float(dbh),
        'basal_radius': float(basal),
        'grow_s': round(dt, 2),
        'raw_leaves': int(n_raw_leaves),
        'kept_leaves': int(kept_leaf_count),
        'leaf_vpl': leaf_vpl,
        'leaf_boost': round(float(leaf_boost), 3),
        'raw_fruits': int(n_fruits_raw),
        'kept_fruits': int(n_fruits_kept),
        'wood': (wood_pos, wood_nrm, wood_uv, wood_attr, wood_meta, wood_idx),
        'leaf': (leaf_pos, leaf_nrm, leaf_uv, leaf_attr, leaf_meta, leaf_idx),
        'fruit': (fruit_pos, fruit_nrm, fruit_uv, fruit_attr, fruit_meta, fruit_idx),
        'nodes': (node_pos_ww, node_rad, node_parent, node_order),
    }


def _assemble_vine_bay(spec: dict[str, Any], plants: list[dict[str, Any]]) -> dict[str, Any]:
    """Mounts 3 distinct forestmodeler-grown grapevines onto one 3.60 m trellised vineyard bay."""
    is_end = bool(spec['end'])
    half_bay = VINEYARD_BAY_LENGTH_M * 0.5
    mount_xs = (-1.18, -0.04, 0.98) if is_end else (-1.15, 0.0, 1.15)
    x_clip_min = -half_bay - 0.06
    x_clip_max = (half_bay - 0.14) if is_end else (half_bay + 0.06)
    h_lo, h_hi = spec['target_height']

    # Virtual node 0 is the rigid trellis anchor at (0, 0, 0).
    all_node_pos = [np.array([[0.0, 0.0, 0.0]], dtype=np.float64)]
    all_node_rad = [np.array([0.05], dtype=np.float32)]
    all_node_info = [np.array([[-1, 0, -1, 1]], dtype=np.int32)]  # parent=-1, order=0, vineIdx=-1, flags=1 (pinned)
    node_offset = 1

    # Start wood with the real chestnut trellis stakes & horizontal wires (anchored to node 0).
    t_pos, t_nrm, t_uv, t_attr, t_meta, t_idx = _build_trellis_hardware(spec['id'], is_end)
    w_pos_list, w_nrm_list, w_uv_list, w_attr_list, w_meta_list, w_idx_list = [t_pos], [t_nrm], [t_uv], [t_attr], [t_meta], [t_idx]
    w_v_off = len(t_pos)

    l_pos_list, l_nrm_list, l_uv_list, l_attr_list, l_meta_list, l_idx_list = [], [], [], [], [], []
    l_v_off = 0
    leaf_id_off = 0

    f_pos_list, f_nrm_list, f_uv_list, f_attr_list, f_meta_list, f_idx_list = [], [], [], [], [], []
    f_v_off = 0

    for vi, (plant, mx) in enumerate(zip(plants, mount_xs)):
        npos, nrad, nparent, norder = plant['nodes']
        # Rigid Y rotation aligning this vine's widest horizontal cordon spread along the +/-X trellis axis.
        upper = npos[npos[:, 1] > 0.30]
        if len(upper) >= 4:
            xz = upper[:, [0, 2]] - upper[:, [0, 2]].mean(axis=0)
            cov = xz.T @ xz
            eigvals, eigvecs = np.linalg.eigh(cov)
            major = eigvecs[:, int(np.argmax(eigvals))]
            rot_ang = -math.atan2(float(major[1]), float(major[0]))
        else:
            rot_ang = 0.0
        cos_a, sin_a = math.cos(rot_ang), math.sin(rot_ang)

        # Keep true metric scale whenever full canopy height is within target; gently normalize only if out of bounds.
        max_leaf_y = float(plant['leaf'][0][:, 1].max()) if len(plant['leaf'][0]) else 0.0
        raw_h = max(float(npos[:, 1].max()) if len(npos) else plant['height'], max_leaf_y, 0.35)
        target_h = h_lo + (h_hi - h_lo) * (0.30 + 0.50 * (vi / 2.0))
        scale = 1.0 if (h_lo <= raw_h <= h_hi + 0.08) else (target_h / raw_h)

        # Transform skeleton nodes identically to mesh vertices.
        npos_t = _trellis_train_points(npos, cos_a, sin_a, scale, mx, x_clip_min, x_clip_max)
        # Rebase parents: vine roots parent to virtual trellis anchor node 0!
        nparent_t = np.where(nparent >= 0, nparent + node_offset, 0).astype(np.int32)
        ninfo_t = np.column_stack([
            nparent_t,
            norder.astype(np.int32),
            np.full(len(npos), vi, dtype=np.int32),
            np.zeros(len(npos), dtype=np.int32),
        ])
        all_node_pos.append(npos_t)
        all_node_rad.append((nrad * scale).astype(np.float32))
        all_node_info.append(ninfo_t)

        def rot_normals(nrm: np.ndarray) -> np.ndarray:
            if len(nrm) == 0:
                return nrm
            out = np.empty_like(nrm)
            out[:, 0] = nrm[:, 0] * cos_a - nrm[:, 2] * sin_a
            out[:, 1] = nrm[:, 1]
            out[:, 2] = nrm[:, 0] * sin_a + nrm[:, 2] * cos_a
            return unit_vecs(out)

        wp, wn, wuv, wa, wm, wi = plant['wood']
        if len(wp):
            w_pos_list.append(_trellis_train_points(wp, cos_a, sin_a, scale, mx, x_clip_min, x_clip_max))
            w_nrm_list.append(rot_normals(wn))
            w_uv_list.append(wuv)
            w_attr_list.append(wa)
            wm2 = wm.copy()
            wm2[:, 1] += node_offset
            w_meta_list.append(wm2)
            w_idx_list.append(wi + w_v_off)
            w_v_off += len(wp)

        lp, ln, luv, la, lm, li = plant['leaf']
        if len(lp):
            l_pos_list.append(_trellis_train_points(lp, cos_a, sin_a, scale, mx, x_clip_min, x_clip_max))
            l_nrm_list.append(rot_normals(ln))
            l_uv_list.append(luv)
            l_attr_list.append(la)
            lm2 = lm.copy()
            lm2[:, 1] += node_offset
            lm2[:, 2] += leaf_id_off
            l_meta_list.append(lm2)
            l_idx_list.append(li + l_v_off)
            l_v_off += len(lp)
            leaf_id_off += int(lm[:, 2].max()) + 1

        fp, fn, fuv, fa, fm_m, fi = plant['fruit']
        if len(fp):
            f_pos_list.append(_trellis_train_points(fp, cos_a, sin_a, scale, mx, x_clip_min, x_clip_max))
            f_nrm_list.append(rot_normals(fn))
            f_uv_list.append(fuv)
            f_attr_list.append(fa)
            fm2 = fm_m.copy()
            fm2[:, 1] += node_offset
            f_meta_list.append(fm2)
            f_idx_list.append(fi + f_v_off)
            f_v_off += len(fp)

        node_offset += len(npos)

    node_pos = np.vstack(all_node_pos)
    node_rad = np.concatenate(all_node_rad)
    node_info = np.vstack(all_node_info)
    w_pos = np.vstack(w_pos_list)
    l_pos = np.vstack(l_pos_list) if l_pos_list else np.zeros((0, 3), dtype=np.float64)
    f_pos = np.vstack(f_pos_list) if f_pos_list else np.zeros((0, 3), dtype=np.float64)
    all_pts = np.vstack([p for p in (w_pos, l_pos, f_pos) if len(p)])
    return {
        'id': spec['id'],
        'name': spec['name'],
        'species': 'grapevine',
        'bay': True,
        'end': is_end,
        'seeds': list(spec['seeds']),
        'age': spec['age'],
        'heightMetres': round(float(all_pts[:, 1].max()), 3),
        'spanXMetres': round(float(all_pts[:, 0].max() - all_pts[:, 0].min()), 3),
        'spanZMetres': round(float(all_pts[:, 2].max() - all_pts[:, 2].min()), 3),
        'crownRadiusMetres': round(float(np.hypot(all_pts[:, 0], all_pts[:, 2]).max()), 3),
        'dbhCentimetres': round(float(np.mean([p['dbh_cm'] for p in plants])), 2),
        'basalRadius': round(float(np.mean([p['basal_radius'] for p in plants])), 4),
        'rawLeaves': sum(p['raw_leaves'] for p in plants),
        'keptLeaves': sum(p['kept_leaves'] for p in plants),
        'leafVpl': plants[0]['leaf_vpl'],
        'rawFruits': sum(p['raw_fruits'] for p in plants),
        'keptFruits': sum(p['kept_fruits'] for p in plants),
        'wood': (w_pos, np.vstack(w_nrm_list), np.vstack(w_uv_list).astype(np.float32), np.vstack(w_attr_list), np.vstack(w_meta_list), np.vstack(w_idx_list).astype(np.uint32)),
        'leaf': (
            l_pos,
            np.vstack(l_nrm_list) if l_nrm_list else np.zeros((0, 3), dtype=np.float64),
            np.vstack(l_uv_list).astype(np.float32) if l_uv_list else np.zeros((0, 2), dtype=np.float32),
            np.vstack(l_attr_list) if l_attr_list else np.zeros((0, 4), dtype=np.float32),
            np.vstack(l_meta_list) if l_meta_list else np.zeros((0, 3), dtype=np.uint32),
            np.vstack(l_idx_list).astype(np.uint32) if l_idx_list else np.zeros((0, 3), dtype=np.uint32),
        ),
        'fruit': (
            f_pos,
            np.vstack(f_nrm_list) if f_nrm_list else np.zeros((0, 3), dtype=np.float64),
            np.vstack(f_uv_list).astype(np.float32) if f_uv_list else np.zeros((0, 2), dtype=np.float32),
            np.vstack(f_attr_list) if f_attr_list else np.zeros((0, 4), dtype=np.float32),
            np.vstack(f_meta_list) if f_meta_list else np.zeros((0, 2), dtype=np.uint32),
            np.vstack(f_idx_list).astype(np.uint32) if f_idx_list else np.zeros((0, 3), dtype=np.uint32),
        ),
        'nodes': (node_pos, node_rad, node_info),
    }


def _assemble_tree(spec: dict[str, Any], plant: dict[str, Any]) -> dict[str, Any]:
    """Finalizes one standalone orchard tree (apple, olive, fig) in Waterworld Y-up space."""
    npos, nrad, nparent, norder = plant['nodes']
    wp, wn, wuv, wa, wm, wi = plant['wood']
    lp, ln, luv, la, lm, li = plant['leaf']
    fp, fn, fuv, fa, fm_m, fi = plant['fruit']
    all_pts = np.vstack([p for p in (wp, lp, fp) if len(p)])
    raw_h = max(float(all_pts[:, 1].max()), 0.5)
    h_lo, h_hi = spec['target_height']
    # Preserve true forestmodeler metric stature whenever inside target range; gentle uniform scale only if outside.
    scale = 1.0 if (h_lo <= raw_h <= h_hi) else ((0.5 * (h_lo + h_hi)) / raw_h)
    if abs(scale - 1.0) > 1e-4:
        npos = npos * scale
        nrad = (nrad * scale).astype(np.float32)
        wp = wp * scale
        lp = lp * scale
        fp = fp * scale
        all_pts = all_pts * scale
    node_info = np.column_stack([
        nparent.astype(np.int32),
        norder.astype(np.int32),
        np.zeros(len(npos), dtype=np.int32),
        np.zeros(len(npos), dtype=np.int32),
    ])
    return {
        'id': spec['id'],
        'name': spec['name'],
        'species': spec['species'],
        'bay': False,
        'end': False,
        'seeds': list(spec['seeds']),
        'age': spec['age'],
        'heightMetres': round(float(all_pts[:, 1].max()), 3),
        'spanXMetres': round(float(all_pts[:, 0].max() - all_pts[:, 0].min()), 3),
        'spanZMetres': round(float(all_pts[:, 2].max() - all_pts[:, 2].min()), 3),
        'crownRadiusMetres': round(float(np.hypot(all_pts[:, 0], all_pts[:, 2]).max()), 3),
        'dbhCentimetres': round(float(plant['dbh_cm'] * scale), 2),
        'basalRadius': round(float(plant['basal_radius'] * scale), 4),
        'rawLeaves': plant['raw_leaves'],
        'keptLeaves': plant['kept_leaves'],
        'leafVpl': plant['leaf_vpl'],
        'rawFruits': plant['raw_fruits'],
        'keptFruits': plant['kept_fruits'],
        'wood': (wp, wn, wuv, wa, wm, wi),
        'leaf': (lp, ln, luv, la, lm, li),
        'fruit': (fp, fn, fuv, fa, fm_m, fi),
        'nodes': (npos, nrad, node_info),
    }


def _audit_prototype_geometry(proto: dict[str, Any]) -> dict[str, Any]:
    """Measures & asserts botanical clearance and zero-detached-leaf physical attachment on the final prototype."""
    wp, _, _, _, wm, _ = proto['wood']
    lp, _, _, _, _, _ = proto['leaf']
    fp, _, _, _, _, _ = proto['fruit']
    leaf_vpl = int(proto.get('leafVpl', 8))
    species = proto['species']
    name = proto['name']

    # Exclude trellis stakes/wires when measuring botanical wood attachment on vine bays.
    bio_wood = wp[wm[:, 0] != MAT['STAKE']] if len(wp) else wp
    # Petiole base sits at midpoint(v0, v1) on every canonical vpl=8 cutout card.
    petioles = 0.5 * (lp[0::leaf_vpl] + lp[1::leaf_vpl]) if len(lp) else np.zeros((0, 3), dtype=np.float64)
    dists, _ = _nearest_wood_with_dist(petioles, bio_wood) if (len(petioles) and len(bio_wood)) else (np.zeros(0), None)
    max_leaf_dist = float(dists.max()) if len(dists) else 0.0
    beyond_18cm = int(np.count_nonzero(dists > 0.18)) if len(dists) else 0

    min_wood_y = float(bio_wood[:, 1].min()) if len(bio_wood) else 0.0
    min_leaf_y = float(lp[:, 1].min()) if len(lp) else 0.0
    min_fruit_y = float(fp[:, 1].min()) if len(fp) else 0.0

    if beyond_18cm > 0:
        raise RuntimeError(
            f'{name}: {beyond_18cm} leaves exceed 0.18 m from surviving wood (max={max_leaf_dist:.3f} m)'
        )
    if species in ('apple', 'olive'):
        if min_wood_y < -0.06:
            raise RuntimeError(f'{name}: wood droops underground (minWoodY={min_wood_y:.3f} m)')
        if min_leaf_y < 0.70:
            raise RuntimeError(f'{name}: leaf dips below orchard clearance (minLeafY={min_leaf_y:.3f} m < 0.70 m)')
        if len(fp) and min_fruit_y < 0.70:
            raise RuntimeError(f'{name}: fruit dips below orchard clearance (minFruitY={min_fruit_y:.3f} m < 0.70 m)')
    elif species == 'fig':
        if min_wood_y < -0.06:
            raise RuntimeError(f'{name}: wood droops underground (minWoodY={min_wood_y:.3f} m)')
        if min_leaf_y < 0.58:
            raise RuntimeError(f'{name}: leaf dips below fig clearance (minLeafY={min_leaf_y:.3f} m < 0.58 m)')
        if len(fp) and min_fruit_y < 0.58:
            raise RuntimeError(f'{name}: fruit dips below fig clearance (minFruitY={min_fruit_y:.3f} m < 0.58 m)')

    return {
        'minWoodY': round(min_wood_y, 4),
        'minLeafY': round(min_leaf_y, 4),
        'minFruitY': round(min_fruit_y, 4),
        'maxLeafToWoodDist': round(max_leaf_dist, 4),
        'leavesBeyond18cm': beyond_18cm,
    }


def _write_specimen_bin(path: pathlib.Path, proto: dict[str, Any]) -> dict[str, Any]:
    audit = _audit_prototype_geometry(proto)
    wp, wn, wuv, wa, wm, wi = proto['wood']
    lp, ln, luv, la, lm, li = proto['leaf']
    fp, fn, fuv, fa, fm_m, fi = proto['fruit']
    npos, nrad, ninfo = proto['nodes']

    header = struct.pack(
        '<12I',
        MAGIC, VERSION,
        len(wp), len(wi),
        len(lp), len(li),
        len(fp), len(fi),
        len(npos),
        SPECIES_ID[proto['species']],
        1 if proto['bay'] else 0,
        int(proto.get('leafVpl', 8)),
    )
    chunks = [header]
    if len(wp):
        chunks.append(np.hstack([wp, wn]).astype('<f4').tobytes())
        chunks.append(wuv.astype('<f4').tobytes())
        chunks.append(wa.astype('<f4').tobytes())
        chunks.append(wm.astype('<u4').tobytes())
    if len(wi):
        chunks.append(wi.astype('<u4').tobytes())
    if len(lp):
        chunks.append(np.hstack([lp, ln]).astype('<f4').tobytes())
        chunks.append(luv.astype('<f4').tobytes())
        chunks.append(la.astype('<f4').tobytes())
        chunks.append(lm.astype('<u4').tobytes())
    if len(li):
        chunks.append(li.astype('<u4').tobytes())
    if len(fp):
        chunks.append(np.hstack([fp, fn]).astype('<f4').tobytes())
        chunks.append(fuv.astype('<f4').tobytes())
        chunks.append(fa.astype('<f4').tobytes())
        chunks.append(fm_m.astype('<u4').tobytes())
    if len(fi):
        chunks.append(fi.astype('<u4').tobytes())
    if len(npos):
        chunks.append(np.column_stack([npos, nrad]).astype('<f4').tobytes())
        chunks.append(ninfo.astype('<i4').tobytes())

    raw = b''.join(chunks)
    path.write_bytes(raw)
    return {
        'id': proto['id'],
        'name': proto['name'],
        'species': proto['species'],
        'bay': proto['bay'],
        'end': proto['end'],
        'seeds': proto['seeds'],
        'age': proto['age'],
        'heightMetres': proto['heightMetres'],
        'spanXMetres': proto['spanXMetres'],
        'spanZMetres': proto['spanZMetres'],
        'crownRadiusMetres': proto['crownRadiusMetres'],
        'dbhCentimetres': proto['dbhCentimetres'],
        'basalRadius': proto['basalRadius'],
        **audit,
        'woodTriangles': int(len(wi)),
        'leafTriangles': int(len(li)),
        'fruitTriangles': int(len(fi)),
        'totalTriangles': int(len(wi) + len(li) + len(fi)),
        'rawLeaves': proto['rawLeaves'],
        'keptLeaves': proto['keptLeaves'],
        'leafVpl': int(proto.get('leafVpl', 8)),
        'rawFruits': proto['rawFruits'],
        'keptFruits': proto['keptFruits'],
        'skeletonNodes': int(len(npos)),
        'file': path.name,
        'bytes': len(raw),
        'sha256': hashlib.sha256(raw).hexdigest(),
    }


def _grow_worker(job):
    (source_str, species, seed, age, wood_budget, target_leaves, max_leaf_boost, blades_per_organ,
     target_fruits, fruit_scale, trunk_clear_y, canopy_floor_y, latitude) = job
    return (species, seed), _grow_single_specimen(
        source_str, species, seed, age, wood_budget, target_leaves, max_leaf_boost, blades_per_organ,
        target_fruits, fruit_scale, trunk_clear_y, canopy_floor_y, latitude,
    )


def main():
    parser = argparse.ArgumentParser(description='Grow cultivated botanicals in forestmodeler for Waterworld WIND continuum.')
    parser.add_argument('--forestmodeler', default='/Users/alexwall/dev/forestmodeler', help='Path to forestmodeler checkout')
    parser.add_argument('--out', default=str(pathlib.Path(tempfile.gettempdir()) / 'waterworld-cultivated-botanicals'),
                        help='Output directory for intermediate specimen binaries & manifest')
    parser.add_argument('--latitude', type=float, default=39.0, help='Growth latitude in degrees (default 39.0 Iberian/Mediterranean)')
    parser.add_argument('--workers', type=int, default=6, help='Parallel grower worker processes')
    args = parser.parse_args()

    source = pathlib.Path(args.forestmodeler).resolve()
    out_dir = pathlib.Path(args.out).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    started = time.perf_counter()

    # Deduplicate growth jobs across all 9 prototypes (9 grapevines + 2 apples + 2 olives + 2 figs = 15 real specimens).
    jobs = []
    seen = set()
    for spec in PROTOTYPE_SPECS:
        for seed in spec['seeds']:
            key = (spec['species'], seed)
            if key in seen:
                continue
            seen.add(key)
            jobs.append((
                str(source), spec['species'], seed, spec['age'],
                spec['wood_budget'], spec['target_leaves_per_plant'], spec.get('max_leaf_boost', 1.65),
                spec.get('blades_per_organ', 1), spec['target_fruits_per_plant'], spec.get('fruit_scale', 1.0),
                spec.get('trunk_clear_y', 0.0), spec.get('canopy_floor_y', 0.0), args.latitude,
            ))

    print(f'Growing {len(jobs)} real forestmodeler specimens from {source} (lat={args.latitude} deg)...', flush=True)
    grown: dict[tuple[str, int], dict[str, Any]] = {}
    with concurrent.futures.ProcessPoolExecutor(max_workers=min(args.workers, len(jobs))) as pool:
        for key, plant in pool.map(_grow_worker, jobs):
            grown[key] = plant
            print(
                f'  grown {plant["species"]:9s} seed={plant["seed"]:3d} age={plant["age"]:2d}  '
                f'H={plant["height"]:5.2f}m  cr={plant["crown_radius"]:4.2f}m  dbh={plant["dbh_cm"]:4.1f}cm  '
                f'wood={len(plant["wood"][5]):5d}t  leaves={plant["kept_leaves"]:4d}/{plant["raw_leaves"]:6d} (x{plant["leaf_boost"]:.2f})  '
                f'fruits={plant["kept_fruits"]:3d}/{plant["raw_fruits"]:4d} ({len(plant["fruit"][5]):4d}t)  ({plant["grow_s"]:.1f}s)',
                flush=True,
            )

    entries = []
    for spec in PROTOTYPE_SPECS:
        if spec['bay']:
            plants = [grown[(spec['species'], s)] for s in spec['seeds']]
            proto = _assemble_vine_bay(spec, plants)
        else:
            proto = _assemble_tree(spec, grown[(spec['species'], spec['seeds'][0])])
        rec = _write_specimen_bin(out_dir / f'{spec["name"]}.bin', proto)
        entries.append(rec)
        print(
            f'  proto {rec["id"]} {rec["name"]:8s}  H={rec["heightMetres"]:4.2f}m  dbh={rec["dbhCentimetres"]:4.1f}cm  '
            f'minY(w={rec["minWoodY"]:+.2f} l={rec["minLeafY"]:+.2f} f={rec["minFruitY"]:+.2f})  '
            f'maxL2W={rec["maxLeafToWoodDist"]:.3f}m (>18cm={rec["leavesBeyond18cm"]})  '
            f'tris={rec["totalTriangles"]:6d} (w={rec["woodTriangles"]} l={rec["leafTriangles"]} f={rec["fruitTriangles"]})',
            flush=True,
        )

    manifest = {
        'format': 'waterworld.cultivated-botanicals-source',
        'version': VERSION,
        'generator': 'scripts/bake-cultivated-botanicals.py',
        'forestmodeler': str(source),
        'latitude': args.latitude,
        'prototypes': entries,
        'elapsedSeconds': round(time.perf_counter() - started, 1),
    }
    (out_dir / 'manifest.json').write_text(json.dumps(manifest, indent=2) + '\n')
    total_tris = sum(e['totalTriangles'] for e in entries)
    print(f'Wrote {len(entries)} prototypes ({total_tris:,} total tris) to {out_dir} in {manifest["elapsedSeconds"]} s', flush=True)


if __name__ == '__main__':
    main()
