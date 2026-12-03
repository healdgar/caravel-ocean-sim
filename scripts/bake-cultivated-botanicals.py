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
VERSION = 1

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
     'target_leaves_per_plant': 560, 'max_leaf_boost': 1.45, 'blades_per_organ': 1,
     'target_fruits_per_plant': 7, 'fruit_scale': 1.0, 'wood_budget': 4800,
     'trunk_clear_y': 0.0, 'canopy_floor_y': 0.08},
    {'id': 1, 'name': 'vine-b', 'species': 'grapevine', 'bay': True, 'end': False,
     'seeds': (404, 505, 606), 'age': 11, 'target_height': (1.25, 1.46),
     'target_leaves_per_plant': 560, 'max_leaf_boost': 1.45, 'blades_per_organ': 1,
     'target_fruits_per_plant': 7, 'fruit_scale': 1.0, 'wood_budget': 4800,
     'trunk_clear_y': 0.0, 'canopy_floor_y': 0.08},
    {'id': 2, 'name': 'vine-end', 'species': 'grapevine', 'bay': True, 'end': True,
     'seeds': (707, 808, 909), 'age': 11, 'target_height': (1.25, 1.46),
     'target_leaves_per_plant': 520, 'max_leaf_boost': 1.45, 'blades_per_organ': 1,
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
     'target_leaves_per_plant': 7350, 'max_leaf_boost': 2.30, 'blades_per_organ': 3,
     'target_fruits_per_plant': 105, 'fruit_scale': 1.15, 'wood_budget': 14000,
     'trunk_clear_y': 1.25, 'canopy_floor_y': 0.92},
    {'id': 6, 'name': 'olive-b', 'species': 'olive', 'bay': False, 'end': False,
     'seeds': (211,), 'age': 32, 'target_height': (5.4, 6.7),
     'target_leaves_per_plant': 7350, 'max_leaf_boost': 2.30, 'blades_per_organ': 3,
     'target_fruits_per_plant': 105, 'fruit_scale': 1.15, 'wood_budget': 14000,
     'trunk_clear_y': 1.25, 'canopy_floor_y': 0.92},
    {'id': 7, 'name': 'fig-a', 'species': 'fig', 'bay': False, 'end': False,
     'seeds': (101,), 'age': 19, 'target_height': (4.3, 5.4),
     'target_leaves_per_plant': 3200, 'max_leaf_boost': 1.50, 'blades_per_organ': 1,
     'target_fruits_per_plant': 108, 'fruit_scale': 1.18, 'wood_budget': 12500,
     'trunk_clear_y': 0.72, 'canopy_floor_y': 0.68},
    {'id': 8, 'name': 'fig-b', 'species': 'fig', 'bay': False, 'end': False,
     'seeds': (219,), 'age': 20, 'target_height': (4.3, 5.4),
     'target_leaves_per_plant': 3200, 'max_leaf_boost': 1.50, 'blades_per_organ': 1,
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


def _build_leaf_template(arch, species: str) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """Constructs a crisp, species-true cupped/folded 3D quad-structured leaf template from forestmodeler's leaf_outline.

    Every leaf emits `vpl = 4 * n_quads` unshared quad vertices matching `buildLeaves` in
    `third_party/threejs-nanites/dag/leaves.ts` so Waterworld's One Continuum leaf cluster DAG grows surviving leaves
    proportionally across LOD levels with zero canopy thinning.

    Local space: +X along midrib from petiole foot (0) to apex (~arch.length),
                 +Y sideways across blade, +Z upward adaxial face normal.
    Returns (verts (vpl,3), norms (vpl,3), along (vpl,), faces (2*n_quads,3)).
    """
    from gardenplans.organs import leaf_outline

    length = float(arch.length)
    half_w = length / max(2.0 * float(arch.aspect_ratio), 1e-4)

    if getattr(arch, 'palmate', False) or species in ('grapevine', 'fig'):
        # 3-quad (vpl=12, 6 triangles) 5-lobed cupped palmate leaf derived from forestmodeler's real polar outline.
        prof = leaf_outline(arch, 65)
        r = np.hypot(prof[:, 0], prof[:, 1])
        # Extract apex, upper shoulder/sinus, lateral lobe tip, and basal lobe directly from forestmodeler's profile.
        apex_xy = prof[0]
        i_sh = int(round(len(prof) * 0.20))
        sh_xy = prof[i_sh]
        # Lateral lobe peak in the middle third of the polar sweep.
        lat_lo, lat_hi = int(round(len(prof) * 0.34)), int(round(len(prof) * 0.64))
        lat_xy = prof[lat_lo + int(np.argmax(r[lat_lo:lat_hi + 1]))]
        # Basal lobe peak in the outer third of the polar sweep.
        bas_lo, bas_hi = int(round(len(prof) * 0.72)), len(prof) - 1
        bas_xy = prof[bas_lo + int(np.argmax(r[bas_lo:bas_hi + 1]))]
        # Distinct sinus between central and lateral lobes (deeper on fig).
        sin_scale = 0.68 if species == 'fig' else 0.80
        sin_xy = np.array([max(sh_xy[0] * sin_scale, 0.24 * length), max(sh_xy[1] * sin_scale, 0.14 * half_w)])

        cup = length * 0.16
        hub = [0.0, 0.0, -cup * 0.14]
        p_apex = [float(apex_xy[0]), 0.0, -cup * 0.34]
        p_sh_r = [float(sh_xy[0]), -float(sh_xy[1]), cup * 0.28]
        p_sh_l = [float(sh_xy[0]), +float(sh_xy[1]), cup * 0.28]
        p_sin_r = [float(sin_xy[0]), -float(sin_xy[1]), cup * 0.16]
        p_sin_l = [float(sin_xy[0]), +float(sin_xy[1]), cup * 0.16]
        p_lat_r = [float(lat_xy[0]), -float(lat_xy[1]), cup * 0.54]
        p_lat_l = [float(lat_xy[0]), +float(lat_xy[1]), cup * 0.54]
        p_bas_r = [float(bas_xy[0]), -float(bas_xy[1]), cup * 0.42]
        p_bas_l = [float(bas_xy[0]), +float(bas_xy[1]), cup * 0.42]

        verts = np.asarray([
            # Quad 0: central V-folded lobe
            hub, p_sh_r, p_apex, p_sh_l,
            # Quad 1: right lateral + basal lobes (cupped upward)
            hub, p_bas_r, p_lat_r, p_sin_r,
            # Quad 2: left lateral + basal lobes (mirror of Quad 1)
            hub, p_sin_l, p_lat_l, p_bas_l,
        ], dtype=np.float64)
        norms = np.zeros_like(verts)
        for j in range(len(verts)):
            dx = verts[j, 0] / max(length, 1e-4)
            dy = verts[j, 1] / max(half_w, 1e-4)
            norms[j] = [0.22 * dx - 0.04, 0.36 * dy, 0.90]
        norms = unit_vecs(norms, (0.0, 0.0, 1.0))
        dist = np.linalg.norm(verts - np.asarray(hub)[None, :], axis=1)
        along = np.clip(dist / max(float(dist.max()), 1e-4), 0.0, 1.0)
        return verts, norms, along, _quad_faces(3)

    if float(arch.aspect_ratio) >= 3.0 or species == 'olive':
        # 3-quad (vpl=12, 6 triangles) crossed 3-leaf Mediterranean olive sprig (Olea europaea opposite-decussate twiglet):
        # 3 slender cupped lanceolate blades fanning from one twig node at 0 deg / -48 deg / +48 deg with 3D pitch & roll
        # so the crown reads lush, opaque, and silvery-shimmering from every angle while conserving full botanical LAI.
        prof = leaf_outline(arch, 17)
        i_mid = int(np.argmax(prof[:, 1]))
        x_mid, w_mid = float(prof[i_mid, 0]), float(prof[i_mid, 1]) * 1.30
        x_tip = float(prof[-1, 0])
        fold_z = max(w_mid * 0.42, length * 0.04)
        arch_z = length * 0.09

        # Base diamond-lanceolate blade (outward +Z adaxial normal):
        # v0=petiole, v1=right mid-belly, v2=pointed apex, v3=left mid-belly.
        # Note |v7 - v0| ~= |v1 - v0| so leaves.ts `rounder` keeps the 3D sprig undistorted across LOD levels.
        base_v = np.asarray([
            [0.0, 0.0, 0.0],
            [x_mid, -w_mid, arch_z + fold_z],
            [x_tip, 0.0, -arch_z * 0.45],
            [x_mid, +w_mid, arch_z + fold_z],
        ], dtype=np.float64)
        base_n = unit_vecs(np.asarray([
            [-0.10, 0.0, 0.99],
            [0.02, -0.36, 0.93],
            [0.26, 0.0, 0.96],
            [0.02, +0.36, 0.93],
        ], dtype=np.float64), (0.0, 0.0, 1.0))

        def _rot_xyz(yaw_deg: float, pitch_deg: float, roll_deg: float) -> np.ndarray:
            cy, sy = math.cos(math.radians(yaw_deg)), math.sin(math.radians(yaw_deg))
            cp, sp = math.cos(math.radians(pitch_deg)), math.sin(math.radians(pitch_deg))
            cr, sr = math.cos(math.radians(roll_deg)), math.sin(math.radians(roll_deg))
            rz = np.array([[cy, -sy, 0.0], [sy, cy, 0.0], [0.0, 0.0, 1.0]])
            ry = np.array([[cp, 0.0, -sp], [0.0, 1.0, 0.0], [sp, 0.0, cp]])
            rx = np.array([[1.0, 0.0, 0.0], [0.0, cr, -sr], [0.0, sr, cr]])
            return rz @ ry @ rx

        sprig_v, sprig_n = [], []
        for yaw_d, pitch_d, roll_d, x_off in (
            (0.0, 8.0, 0.0, 0.0),
            (-48.0, 18.0, 26.0, 0.05 * length),
            (+48.0, 14.0, -26.0, 0.05 * length),
        ):
            r = _rot_xyz(yaw_d, pitch_d, roll_d)
            v = (base_v @ r.T) + np.array([x_off, 0.0, 0.0])
            n = unit_vecs(base_n @ r.T, (0.0, 0.0, 1.0))
            sprig_v.append(v)
            sprig_n.append(n)
        verts = np.vstack(sprig_v)
        norms = np.vstack(sprig_n)
        dist = np.linalg.norm(verts, axis=1)
        along = np.clip(dist / max(float(dist.max()), 1e-4), 0.0, 1.0)
        return verts, norms, along, _quad_faces(3)

    # 2-quad (vpl=8, 4 triangles) V-folded cupped ovate blade (apple) from forestmodeler's leaf_outline.
    prof = leaf_outline(arch, 25)
    x_tip = float(prof[-1, 0])
    p1 = prof[int(round(len(prof) * 0.34))]
    p2 = prof[int(round(len(prof) * 0.68))]
    fold1 = float(p1[1]) * 0.34
    fold2 = float(p2[1]) * 0.28
    arch_z = length * 0.12
    verts = np.asarray([
        # Quad 0: right V-folded half
        [0.0, 0.0, 0.0],                             # 0: petiole
        [p1[0], -p1[1], arch_z * 0.30 + fold1],      # 1: right belly
        [p2[0], -p2[1], arch_z * 0.22 + fold2],      # 2: right upper margin
        [x_tip, 0.0, -arch_z * 0.55],                # 3: drooping apex
        # Quad 1: left V-folded half
        [0.0, 0.0, 0.0],                             # 4: petiole
        [x_tip, 0.0, -arch_z * 0.55],                # 5: drooping apex
        [p2[0], +p2[1], arch_z * 0.22 + fold2],      # 6: left upper margin
        [p1[0], +p1[1], arch_z * 0.30 + fold1],      # 7: left belly
    ], dtype=np.float64)
    norms = unit_vecs(np.asarray([
        [-0.10, 0.0, 0.99],
        [-0.06, -0.36, 0.93],
        [0.12, -0.32, 0.94],
        [0.32, 0.0, 0.95],
        [-0.10, 0.0, 0.99],
        [0.32, 0.0, 0.95],
        [0.12, +0.32, 0.94],
        [-0.06, +0.36, 0.93],
    ], dtype=np.float64), (0.0, 0.0, 1.0))
    along = np.clip(verts[:, 0] / max(x_tip, 1e-4), 0.0, 1.0)
    return verts, norms, along, _quad_faces(2)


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
                     mat_id: int, tone: float, cap_end: bool = False) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """Builds a closed physical 3D tapered tube in Waterworld Y-up space for chestnut trellis stakes & wires."""
    n_seg = len(pts) - 1
    rings = []
    ring_norms = []
    prev_u = None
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
        for k in range(sides):
            ang = (k / float(sides)) * 2.0 * math.pi
            n = u * math.cos(ang) + v * math.sin(ang)
            ring.append(p + n * r)
            norms.append(n)
        rings.append(ring)
        ring_norms.append(norms)

    verts, norms, attrs, faces = [], [], [], []
    for s in range(n_seg + 1):
        ao = max(0.32, min(0.95, 0.44 + 0.46 * max(pts[s][1], 0.0) * 0.38))
        for k in range(sides):
            verts.append(rings[s][k])
            norms.append(ring_norms[s][k])
            attrs.append([ao, tone, 0.5, radii[s]])
    for s in range(n_seg):
        b0 = s * sides
        b1 = (s + 1) * sides
        for k in range(sides):
            kn = (k + 1) % sides
            faces.append([b0 + k, b0 + kn, b1 + kn])
            faces.append([b0 + k, b1 + kn, b1 + k])
    if cap_end:
        tip = np.asarray(pts[n_seg], dtype=np.float64)
        tan = tip - np.asarray(pts[n_seg - 1], dtype=np.float64)
        tan /= max(np.linalg.norm(tan), 1e-8)
        tip_idx = len(verts)
        verts.append(tip)
        norms.append(tan)
        attrs.append([0.82, tone, 0.7, radii[n_seg]])
        b_end = n_seg * sides
        for k in range(sides):
            kn = (k + 1) % sides
            faces.append([b_end + k, b_end + kn, tip_idx])

    v_arr = np.asarray(verts, dtype=np.float64)
    n_arr = np.asarray(norms, dtype=np.float64)
    a_arr = np.asarray(attrs, dtype=np.float32)
    meta = np.zeros((len(v_arr), 2), dtype=np.uint32)
    meta[:, 0] = mat_id
    meta[:, 1] = 0  # Trellis stakes & wires anchor to skeleton node 0 (rigid bone 0!)
    f_arr = np.asarray(faces, dtype=np.uint32)
    return v_arr, n_arr, a_arr, meta, f_arr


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
    vs, ns, ats, ms, fs = [], [], [], [], []
    v_off = 0
    for v, n, a, m, f in parts:
        vs.append(v)
        ns.append(n)
        ats.append(a)
        ms.append(m)
        fs.append(f + v_off)
        v_off += len(v)
    return (
        np.vstack(vs),
        np.vstack(ns),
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
    tess = Tessellation(radial_base=7, radial_falloff=0.72, radial_min=4, radial_error=0.008, radial_max=14)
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
    templates = [_build_leaf_template(arch, species) for arch in plan.leaves]
    leaf_vpl = int(templates[0][0].shape[0]) if templates else 8

    leaf_pos_list, leaf_nrm_list, leaf_attr_list, leaf_meta_list, leaf_idx_list = [], [], [], [], []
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

    for a_id, (tv, tn, ta, tf_faces) in enumerate(templates):
        sel = np.flatnonzero(leaves_org.archetype == a_id)
        if len(sel) == 0:
            continue
        f_fm = leaves_org.normal[sel].astype(np.float64)
        f_fm = unit_vecs(f_fm, (1.0, 0.0, 0.0))
        b_fm = leaves_org.binormal[sel].astype(np.float64)
        n_fm = np.cross(f_fm, b_fm)
        n_fm = unit_vecs(n_fm, (0.0, 0.0, 1.0))
        # Present adaxial leaf face skyward (matches forestmodeler build_leaf_mesh).
        n_fm[n_fm[:, 2] < 0.0] *= -1.0
        b_fm = unit_vecs(np.cross(n_fm, f_fm), (0.0, 1.0, 0.0))

        sc = leaves_org.scale[sel].astype(np.float64)[:, None, None]
        pos_fm = leaves_org.position[sel].astype(np.float64)[:, None, :]

        local = tv[None, :, :] * sc
        world_fm = (local[:, :, 0:1] * f_fm[:, None, :]
                    + local[:, :, 1:2] * b_fm[:, None, :]
                    + local[:, :, 2:3] * n_fm[:, None, :]) + pos_fm
        wnorm_fm = (tn[None, :, 0:1] * f_fm[:, None, :]
                    + tn[None, :, 1:2] * b_fm[:, None, :]
                    + tn[None, :, 2:3] * n_fm[:, None, :])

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

        orig_nodes = leaves_org.node_index[sel]
        mapped_nodes = np.where((orig_nodes >= 0) & (orig_nodes < len(old_to_new)),
                                old_to_new[np.clip(orig_nodes, 0, len(old_to_new) - 1)], -1)
        if len(seated_wood_nodes) == n_leaves:
            # Lock seated leaves directly to the exact branch node of the wood vertex they touch!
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
        rnd = (hash_u32(sel.astype(np.uint32) ^ np.uint32(seed * 31 + 7)) & np.uint32(65535)).astype(np.float32) / 65535.0
        ao_leaf = np.clip(0.20 + 0.45 * radial + 0.35 * l_exp, 0.14, 1.0)
        tone_leaf = np.clip(0.14 + 0.42 * h_frac + 0.24 * l_exp + 0.24 * rnd, 0.0, 1.0)
        ao_rep = np.repeat(ao_leaf, nv) * np.tile(0.86 + 0.16 * ta, m)
        tone_rep = np.repeat(tone_leaf, nv)
        exp_rep = np.repeat(l_exp, nv)
        along_rep = np.tile(ta.astype(np.float32), m)

        leaf_pos_list.append(wpos_ww)
        leaf_nrm_list.append(wnrm_ww)
        leaf_attr_list.append(np.column_stack([np.clip(ao_rep, 0.1, 1.0), tone_rep, exp_rep, along_rep]).astype(np.float32))
        leaf_meta_list.append(np.column_stack([mat_rep, node_rep, leaf_id_rep]).astype(np.uint32))
        leaf_idx_list.append((tf_faces[None, :, :] + (np.arange(m, dtype=np.uint32) * nv)[:, None, None]).reshape(-1, 3) + leaf_v_off)
        leaf_v_off += m * nv

    if leaf_pos_list:
        leaf_pos = np.vstack(leaf_pos_list)
        leaf_nrm = np.vstack(leaf_nrm_list)
        leaf_attr = np.vstack(leaf_attr_list)
        leaf_meta = np.vstack(leaf_meta_list)
        leaf_idx = np.vstack(leaf_idx_list).astype(np.uint32)
    else:
        leaf_pos = np.zeros((0, 3), dtype=np.float64)
        leaf_nrm = np.zeros((0, 3), dtype=np.float64)
        leaf_attr = np.zeros((0, 4), dtype=np.float32)
        leaf_meta = np.zeros((0, 3), dtype=np.uint32)
        leaf_idx = np.zeros((0, 3), dtype=np.uint32)

    # 3. Real 3D hanging fruits from forestmodeler place_fruits + build_fruit_mesh!
    fruit_pos = np.zeros((0, 3), dtype=np.float64)
    fruit_nrm = np.zeros((0, 3), dtype=np.float64)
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
                    f_node_raw = getattr(f_mesh, 'node_index', None)
                    if f_node_raw is None:
                        try:
                            from gardenplans.mesh import fruit_node_indices
                            f_node_raw = fruit_node_indices(f_mesh)
                        except Exception:
                            f_node_raw = None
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
        'wood': (wood_pos, wood_nrm, wood_attr, wood_meta, wood_idx),
        'leaf': (leaf_pos, leaf_nrm, leaf_attr, leaf_meta, leaf_idx),
        'fruit': (fruit_pos, fruit_nrm, fruit_attr, fruit_meta, fruit_idx),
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
    t_pos, t_nrm, t_attr, t_meta, t_idx = _build_trellis_hardware(spec['id'], is_end)
    w_pos_list, w_nrm_list, w_attr_list, w_meta_list, w_idx_list = [t_pos], [t_nrm], [t_attr], [t_meta], [t_idx]
    w_v_off = len(t_pos)

    l_pos_list, l_nrm_list, l_attr_list, l_meta_list, l_idx_list = [], [], [], [], []
    l_v_off = 0
    leaf_id_off = 0

    f_pos_list, f_nrm_list, f_attr_list, f_meta_list, f_idx_list = [], [], [], [], []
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

        wp, wn, wa, wm, wi = plant['wood']
        if len(wp):
            w_pos_list.append(_trellis_train_points(wp, cos_a, sin_a, scale, mx, x_clip_min, x_clip_max))
            w_nrm_list.append(rot_normals(wn))
            w_attr_list.append(wa)
            wm2 = wm.copy()
            wm2[:, 1] += node_offset
            w_meta_list.append(wm2)
            w_idx_list.append(wi + w_v_off)
            w_v_off += len(wp)

        lp, ln, la, lm, li = plant['leaf']
        if len(lp):
            l_pos_list.append(_trellis_train_points(lp, cos_a, sin_a, scale, mx, x_clip_min, x_clip_max))
            l_nrm_list.append(rot_normals(ln))
            l_attr_list.append(la)
            lm2 = lm.copy()
            lm2[:, 1] += node_offset
            lm2[:, 2] += leaf_id_off
            l_meta_list.append(lm2)
            l_idx_list.append(li + l_v_off)
            l_v_off += len(lp)
            leaf_id_off += int(lm[:, 2].max()) + 1

        fp, fn, fa, fm_m, fi = plant['fruit']
        if len(fp):
            f_pos_list.append(_trellis_train_points(fp, cos_a, sin_a, scale, mx, x_clip_min, x_clip_max))
            f_nrm_list.append(rot_normals(fn))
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
        'wood': (w_pos, np.vstack(w_nrm_list), np.vstack(w_attr_list), np.vstack(w_meta_list), np.vstack(w_idx_list).astype(np.uint32)),
        'leaf': (
            l_pos,
            np.vstack(l_nrm_list) if l_nrm_list else np.zeros((0, 3), dtype=np.float64),
            np.vstack(l_attr_list) if l_attr_list else np.zeros((0, 4), dtype=np.float32),
            np.vstack(l_meta_list) if l_meta_list else np.zeros((0, 3), dtype=np.uint32),
            np.vstack(l_idx_list).astype(np.uint32) if l_idx_list else np.zeros((0, 3), dtype=np.uint32),
        ),
        'fruit': (
            f_pos,
            np.vstack(f_nrm_list) if f_nrm_list else np.zeros((0, 3), dtype=np.float64),
            np.vstack(f_attr_list) if f_attr_list else np.zeros((0, 4), dtype=np.float32),
            np.vstack(f_meta_list) if f_meta_list else np.zeros((0, 2), dtype=np.uint32),
            np.vstack(f_idx_list).astype(np.uint32) if f_idx_list else np.zeros((0, 3), dtype=np.uint32),
        ),
        'nodes': (node_pos, node_rad, node_info),
    }


def _assemble_tree(spec: dict[str, Any], plant: dict[str, Any]) -> dict[str, Any]:
    """Finalizes one standalone orchard tree (apple, olive, fig) in Waterworld Y-up space."""
    npos, nrad, nparent, norder = plant['nodes']
    wp, wn, wa, wm, wi = plant['wood']
    lp, ln, la, lm, li = plant['leaf']
    fp, fn, fa, fm_m, fi = plant['fruit']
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
        'wood': (wp, wn, wa, wm, wi),
        'leaf': (lp, ln, la, lm, li),
        'fruit': (fp, fn, fa, fm_m, fi),
        'nodes': (npos, nrad, node_info),
    }


def _audit_prototype_geometry(proto: dict[str, Any]) -> dict[str, Any]:
    """Measures & asserts botanical clearance and zero-detached-leaf physical attachment on the final prototype."""
    wp, _, _, wm, _ = proto['wood']
    lp, _, _, _, _ = proto['leaf']
    fp, _, _, _, _ = proto['fruit']
    leaf_vpl = int(proto.get('leafVpl', 8))
    species = proto['species']
    name = proto['name']

    # Exclude trellis stakes/wires when measuring botanical wood attachment on vine bays.
    bio_wood = wp[wm[:, 0] != MAT['STAKE']] if len(wp) else wp
    petioles = lp[0::leaf_vpl] if len(lp) else np.zeros((0, 3), dtype=np.float64)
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
    wp, wn, wa, wm, wi = proto['wood']
    lp, ln, la, lm, li = proto['leaf']
    fp, fn, fa, fm_m, fi = proto['fruit']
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
        chunks.append(wa.astype('<f4').tobytes())
        chunks.append(wm.astype('<u4').tobytes())
    if len(wi):
        chunks.append(wi.astype('<u4').tobytes())
    if len(lp):
        chunks.append(np.hstack([lp, ln]).astype('<f4').tobytes())
        chunks.append(la.astype('<f4').tobytes())
        chunks.append(lm.astype('<u4').tobytes())
    if len(li):
        chunks.append(li.astype('<u4').tobytes())
    if len(fp):
        chunks.append(np.hstack([fp, fn]).astype('<f4').tobytes())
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
                f'wood={len(plant["wood"][4]):5d}t  leaves={plant["kept_leaves"]:4d}/{plant["raw_leaves"]:6d} (x{plant["leaf_boost"]:.2f})  '
                f'fruits={plant["kept_fruits"]:3d}/{plant["raw_fruits"]:4d} ({len(plant["fruit"][4]):4d}t)  ({plant["grow_s"]:.1f}s)',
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
