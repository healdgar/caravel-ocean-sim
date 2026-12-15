#!/usr/bin/env python3
# Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
"""Canonical 206-Bone Skeleton-First Body Binder (AGENTS.md rules 1-3).

Conforms all 12 living desktop human continuum bodies (assets/crew/continuum/<id>),
all 6 cold-weather garments (assets/crew/wardrobe/<id>), and the 12-type strand hair
continuum (assets/crew/hair-continuum) directly onto the single canonical BodyParts3D
206-bone skeleton rest frame:
  - Male bodies (7):   CANON_206_MALE (exact CREW_REST_MALE_PLACES + all 38 exact
                       BodyParts3D MRI metacarpal/phalanx knuckle pivots).
  - Female bodies (5): CANON_206_FEMALE (exact analytical dimorphic transform of
                       CANON_206_MALE: uniform S_F = 0.955, narrower shoulder/arm X
                       offset -0.015 * side / clavicle -0.008 * side, and pure rigid
                       vertical-stance leg adduction -0.1155 rad about hip + flat-sole
                       ankle counter-roll so 1550s skirts stay unstretched).

Key guarantees:
  1. 100% zero cross-finger skin bleed (crossFingerBleed == 0): every hand/finger vertex
     in both atlas.bin.gz and body.glb is cleanly partitioned to at most ONE digit plus
     hand/forearm with smooth disjoint C1 ramps across MCP, PIP, and DIP condyles.
  2. 100% rigid head + 13 FACIAL_* translation (R = I, scale = 1.0) anchored by orbital
     center onto the BodyParts3D skull orbits: preserves sculpted faces, 3D spherical
     eyeballs, 3D openable mouths/teeth/tongue, and 4K BC7/ASTC UVs bit-for-bit.
  3. Zero torso bunching: pelvis..spine_05..neck_01 conform via one smooth upright column.
  4. Preserves exact continuum v3 atlas invariants (bit-identical group LOD spheres,
     monotonic child-in-parent containment, 4 descending uint8 skin weights summing to
     255, tight updated rig spheres & type sphere, SHA-256 receipts, untouched 4K BC7/ASTC).
  5. Rebuilds body.glb joint hierarchy, inverseBindMatrices, and retargets Idle/Walk/Brace
     clips onto CANON_206 with clean 0-deg straight bind finger tracks & grounded soles.

Usage:
  python3 scripts/bind-body-to-skeleton-206.py [--only=sailor-male,captain,villager-female]
                                               [--backup-dir=<path>] [--skip-hair]
                                               [--skip-garments] [--force]
"""
from __future__ import annotations

import argparse
import gzip
import hashlib
import json
import math
import pathlib
import shutil
import struct
import subprocess
import sys
import time
from typing import Any

import numpy as np

ROOT = pathlib.Path(__file__).resolve().parent.parent

# Canonical analytical dimorphism constants (MUST match js/wgsl/human-skeleton-206.js skelCanonFit!)
FEMALE_SCALE = 0.955
FEMALE_ARM_DX = -0.015       # * side (+1 left, -1 right): narrower female shoulders
FEMALE_CLAV_DX = -0.008      # * side
FEMALE_LEG_ADDUCT = 0.1155   # rad (~6.62 deg) inward Z rotation about hip for straight vertical stance

# Canonical orbital centers measured directly against BodyParts3D cranium orbits & maxilla
CANON_EYE_MALE = np.array([0.0, 1.6480, 0.0720], dtype=np.float64)
CANON_EYE_FEMALE = CANON_EYE_MALE * FEMALE_SCALE

# Continuum v3 atlas binary layout constants (js/continuum-format.js)
CONTINUUM_ATLAS_MAGIC = 0x4D544E43
CONTINUUM_ATLAS_VERSION = 3
CONTINUUM_HEADER_WORDS = 32
CONTINUUM_TYPE_WORDS = 32
CONTINUUM_CLUSTER_WORDS = 16
CONTINUUM_VERTEX_WORDS = 4
CONTINUUM_GROUP_WHOLE = 65535

H_MAGIC, H_VERSION, H_TYPE_COUNT, H_TYPES_AT = 0, 1, 2, 3
H_CLUSTERS_AT, H_CLUSTER_COUNT, H_VERTICES_AT, H_VERTEX_COUNT = 4, 5, 6, 7
H_INDICES_AT, H_INDEX_COUNT, H_CHAINS_AT, H_WORDS = 8, 9, 10, 11
H_STREAMS, H_SKIN, H_UV, H_RIDER, H_WIND, H_SURFACE, H_CONES, H_GROUP_PARTS = 15, 16, 17, 18, 19, 20, 21, 23

T_LOW, T_SPAN, T_SPHERE = 0, 3, 4
T_CLUSTER_FIRST, T_CLUSTER_COUNT, T_CHAIN_VERTICES, T_STEP_COUNT, T_CHAIN_VERTEX_COUNT = 8, 9, 10, 11, 12
T_RECORDS, T_TRIANGLES, T_STEPS, T_FAR_FIRST = 13, 14, 15, 16
T_SPLAT_RX, T_SPLAT_RY, T_SPLAT_CENTRE, T_SPLAT_AREA, T_FLAGS = 17, 18, 19, 22, 23

CREW_BODIES = [
    ("sailor-male", "male"),
    ("villager-female", "female"),
    ("captain", "male"),
    ("captain-female", "female"),
    ("soldier", "male"),
    ("algonquian-male", "male"),
    ("algonquian-female", "female"),
    ("caribbean-male", "male"),
    ("caribbean-female", "female"),
    ("maya-male", "male"),
    ("maya-female", "female"),
    ("andean-male", "male"),
    ("andean-female", "female"),
]

CREW_GARMENTS = [
    ("algonquian-male-robe", "algonquian-male", "male"),
    ("algonquian-female-robe", "algonquian-female", "female"),
    ("sailor-male-cloak", "sailor-male", "male"),
    ("villager-female-cloak", "villager-female", "female"),
    ("captain-cloak", "captain", "male"),
    ("soldier-cloak", "soldier", "male"),
]

# Mapping from the 38 hand/finger crew skeleton slots -> exact BodyParts3D 206-bone manifest bone IDs
HAND_SLOT_TO_BP3D = {
    "index_metacarpal_l": "metacarpale_2_l",
    "index_01_l": "phalanx_prox_2_l",
    "index_02_l": "phalanx_med_2_l",
    "index_03_l": "phalanx_dist_2_l",
    "middle_metacarpal_l": "metacarpale_3_l",
    "middle_01_l": "phalanx_prox_3_l",
    "middle_02_l": "phalanx_med_3_l",
    "middle_03_l": "phalanx_dist_3_l",
    "pinky_metacarpal_l": "metacarpale_5_l",
    "pinky_01_l": "phalanx_prox_5_l",
    "pinky_02_l": "phalanx_med_5_l",
    "pinky_03_l": "phalanx_dist_5_l",
    "ring_metacarpal_l": "metacarpale_4_l",
    "ring_01_l": "phalanx_prox_4_l",
    "ring_02_l": "phalanx_med_4_l",
    "ring_03_l": "phalanx_dist_4_l",
    "thumb_01_l": "metacarpale_1_l",
    "thumb_02_l": "phalanx_prox_1_l",
    "thumb_03_l": "phalanx_dist_1_l",
    "index_metacarpal_r": "metacarpale_2_r",
    "index_01_r": "phalanx_prox_2_r",
    "index_02_r": "phalanx_med_2_r",
    "index_03_r": "phalanx_dist_2_r",
    "middle_metacarpal_r": "metacarpale_3_r",
    "middle_01_r": "phalanx_prox_3_r",
    "middle_02_r": "phalanx_med_3_r",
    "middle_03_r": "phalanx_dist_3_r",
    "pinky_metacarpal_r": "metacarpale_5_r",
    "pinky_01_r": "phalanx_prox_5_r",
    "pinky_02_r": "phalanx_med_5_r",
    "pinky_03_r": "phalanx_dist_5_r",
    "ring_metacarpal_r": "metacarpale_4_r",
    "ring_01_r": "phalanx_prox_4_r",
    "ring_02_r": "phalanx_med_4_r",
    "ring_03_r": "phalanx_dist_4_r",
    "thumb_01_r": "metacarpale_1_r",
    "thumb_02_r": "phalanx_prox_1_r",
    "thumb_03_r": "phalanx_dist_1_r",
}

FINGER_SPECS_L = [
    ("thumb",  47, 48, 49, None),
    ("index",  32, 33, 34, 31),
    ("middle", 36, 37, 38, 35),
    ("ring",   44, 45, 46, 43),
    ("pinky",  40, 41, 42, 39),
]
FINGER_SPECS_R = [
    ("thumb",  74, 75, 76, None),
    ("index",  59, 60, 61, 58),
    ("middle", 63, 64, 65, 62),
    ("ring",   71, 72, 73, 70),
    ("pinky",  67, 68, 69, 66),
]


# -------------------------------------------------------------------------------------- Math & Quat Helpers

def rot_z(ang: float) -> np.ndarray:
    c, s = math.cos(ang), math.sin(ang)
    return np.array([[c, -s, 0.0], [s, c, 0.0], [0.0, 0.0, 1.0]], dtype=np.float64)


def rodrigues(u: np.ndarray, v: np.ndarray) -> np.ndarray:
    un = np.linalg.norm(u)
    vn = np.linalg.norm(v)
    if un < 1e-8 or vn < 1e-8:
        return np.eye(3, dtype=np.float64)
    u = u / un
    v = v / vn
    c = float(np.clip(np.dot(u, v), -1.0, 1.0))
    if c > 0.999999:
        return np.eye(3, dtype=np.float64)
    if c < -0.999999:
        ax = np.cross(u, np.array([0.0, 1.0, 0.0]))
        if np.linalg.norm(ax) < 1e-5:
            ax = np.cross(u, np.array([1.0, 0.0, 0.0]))
        ax /= np.linalg.norm(ax)
        return 2.0 * np.outer(ax, ax) - np.eye(3, dtype=np.float64)
    k = np.cross(u, v)
    s = float(np.linalg.norm(k))
    k /= s
    K = np.array([[0.0, -k[2], k[1]], [k[2], 0.0, -k[0]], [-k[1], k[0], 0.0]], dtype=np.float64)
    return np.eye(3, dtype=np.float64) + s * K + (1.0 - c) * (K @ K)


def polar_rotation(A: np.ndarray) -> np.ndarray:
    """Nearest proper rotation matrix (det = +1) to 3x3 linear matrix A via SVD."""
    U, _, Vt = np.linalg.svd(A)
    R = U @ Vt
    if np.linalg.det(R) < 0.0:
        U[:, -1] *= -1.0
        R = U @ Vt
    return R


def quat_to_mat3(q: np.ndarray) -> np.ndarray:
    x, y, z, w = q
    n = math.sqrt(x * x + y * y + z * z + w * w)
    if n < 1e-12:
        return np.eye(3, dtype=np.float64)
    x, y, z, w = x / n, y / n, z / n, w / n
    return np.array([
        [1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y)],
        [2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x)],
        [2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)],
    ], dtype=np.float64)


def mat3_to_quat(M: np.ndarray) -> np.ndarray:
    tr = float(M[0, 0] + M[1, 1] + M[2, 2])
    if tr > 0.0:
        s = math.sqrt(tr + 1.0) * 2.0
        w = 0.25 * s
        x = (M[2, 1] - M[1, 2]) / s
        y = (M[0, 2] - M[2, 0]) / s
        z = (M[1, 0] - M[0, 1]) / s
    elif M[0, 0] > M[1, 1] and M[0, 0] > M[2, 2]:
        s = math.sqrt(1.0 + M[0, 0] - M[1, 1] - M[2, 2]) * 2.0
        w = (M[2, 1] - M[1, 2]) / s
        x = 0.25 * s
        y = (M[0, 1] + M[1, 0]) / s
        z = (M[0, 2] + M[2, 0]) / s
    elif M[1, 1] > M[2, 2]:
        s = math.sqrt(1.0 + M[1, 1] - M[0, 0] - M[2, 2]) * 2.0
        w = (M[0, 2] - M[2, 0]) / s
        x = (M[0, 1] + M[1, 0]) / s
        y = 0.25 * s
        z = (M[1, 2] + M[2, 1]) / s
    else:
        s = math.sqrt(1.0 + M[2, 2] - M[0, 0] - M[1, 1]) * 2.0
        w = (M[1, 0] - M[0, 1]) / s
        x = (M[0, 2] + M[2, 0]) / s
        y = (M[1, 2] + M[2, 1]) / s
        z = 0.25 * s
    q = np.array([x, y, z, w], dtype=np.float64)
    q /= max(float(np.linalg.norm(q)), 1e-12)
    return q


def quat_slerp(a: np.ndarray, b: np.ndarray, t: float) -> np.ndarray:
    a = a / max(float(np.linalg.norm(a)), 1e-12)
    b = b / max(float(np.linalg.norm(b)), 1e-12)
    d = float(np.dot(a, b))
    if d < 0.0:
        b = -b
        d = -d
    if d > 0.9995:
        q = a * (1.0 - t) + b * t
        return q / max(float(np.linalg.norm(q)), 1e-12)
    th = math.acos(min(1.0, max(-1.0, d)))
    s = math.sin(th)
    return (math.sin((1.0 - t) * th) * a + math.sin(t * th) * b) / s


def make_affine(A: np.ndarray, t: np.ndarray) -> np.ndarray:
    M = np.eye(4, dtype=np.float64)
    M[:3, :3] = A
    M[:3, 3] = t
    return M


def make_segment_affine(
    p0_old: np.ndarray,
    p1_old: np.ndarray,
    p0_new: np.ndarray,
    p1_new: np.ndarray,
    radial: float = 1.0,
    axial_clamp: tuple[float, float] = (0.78, 1.25),
) -> np.ndarray:
    v_old = p1_old - p0_old
    v_new = p1_new - p0_new
    lo = float(np.linalg.norm(v_old))
    ln = float(np.linalg.norm(v_new))
    if lo < 1e-5 or ln < 1e-5:
        return make_affine(np.eye(3) * radial, p0_new - radial * p0_old)
    R = rodrigues(v_old, v_new)
    d_new = v_new / ln
    s_ax = float(np.clip(ln / lo, axial_clamp[0], axial_clamp[1]))
    # Scale along d_new by s_ax, radially by radial: (radial*I + (s_ax - radial) * d*d^T) @ R
    S_dir = radial * np.eye(3, dtype=np.float64) + (s_ax - radial) * np.outer(d_new, d_new)
    A = S_dir @ R
    t = p0_new - A @ p0_old
    return make_affine(A, t)


def make_hand_frame(
    wrist: np.ndarray,
    mid_tip: np.ndarray,
    idx_knuckle: np.ndarray,
    pnk_knuckle: np.ndarray,
    side: float,
) -> tuple[np.ndarray, float]:
    """Returns right-handed orthonormal 3x3 basis [X, Y, Z] (columns) and length wrist->mid_tip.
    X points wrist -> middle tip, Y points dorsal (+Y up in T-pose), Z points pinky -> index (+Z anterior)."""
    v = mid_tip - wrist
    length = float(np.linalg.norm(v))
    X = v / max(length, 1e-6)
    z_hint = idx_knuckle - pnk_knuckle
    z_hint = z_hint - X * float(np.dot(z_hint, X))
    if float(np.linalg.norm(z_hint)) < 1e-5:
        z_hint = np.array([0.0, 0.0, 1.0], dtype=np.float64)
        z_hint = z_hint - X * float(np.dot(z_hint, X))
    z_hint /= max(float(np.linalg.norm(z_hint)), 1e-6)
    # Left (side=+1): X≈+X, Z≈+Z -> cross(Z, X) = +Y. Right (side=-1): X≈-X, Z≈+Z -> -cross(Z, X) = +Y.
    Y = side * np.cross(z_hint, X)
    Y /= max(float(np.linalg.norm(Y)), 1e-6)
    # Left: cross(X, Y) = +Z. Right: -cross(X, Y) = +Z.
    Z = side * np.cross(X, Y)
    Z /= max(float(np.linalg.norm(Z)), 1e-6)
    return np.column_stack([X, Y, Z]), length


def smoothstep_scalar(e0: float, e1: float, x: float) -> float:
    t = (x - e0) / (e1 - e0)
    if t <= 0.0:
        return 0.0
    if t >= 1.0:
        return 1.0
    return t * t * (3.0 - 2.0 * t)


def smoothstep(e0: float, e1: float, x: np.ndarray) -> np.ndarray:
    t = np.clip((x - e0) / (e1 - e0), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


# -------------------------------------------------------------------------------------- Load Canonical 206-Bone Rest

def load_canonical_206_skeleton() -> tuple[list[str], list[int], dict[str, int], np.ndarray, np.ndarray]:
    """Loads CREW_JOINT_NAMES, CREW_JOINT_PARENTS, and builds exact CANON_206_MALE & CANON_206_FEMALE."""
    js = """
    import { CREW_JOINT_NAMES, CREW_JOINT_PARENTS, CREW_REST_MALE_PLACES, CREW_SLOT } from './js/crew-skeleton.js';
    console.log(JSON.stringify({ names: CREW_JOINT_NAMES, parents: CREW_JOINT_PARENTS, male: CREW_REST_MALE_PLACES, slot: CREW_SLOT }));
    """
    info = json.loads(subprocess.check_output(["node", "--input-type=module", "-e", js], cwd=str(ROOT), text=True))
    names: list[str] = info["names"]
    parents: list[int] = info["parents"]
    slot: dict[str, int] = info["slot"]
    canon_male = np.asarray(info["male"], dtype=np.float64).copy()

    # Overwrite all 38 hand/finger joints with exact BodyParts3D MRI bone pivots from skeleton-continuum/manifest.json!
    skel_manifest = json.loads((ROOT / "assets/crew/skeleton-continuum/manifest.json").read_text(encoding="utf-8"))
    bones_by_id = {b["id"]: b for b in skel_manifest["rig"]["bones"]}
    for jname, bid in HAND_SLOT_TO_BP3D.items():
        if bid not in bones_by_id:
            raise RuntimeError(f"Missing BodyParts3D bone '{bid}' in skeleton-continuum/manifest.json")
        canon_male[slot[jname]] = np.asarray(bones_by_id[bid]["pivot"], dtype=np.float64)

    # Exact analytical dimorphic female canonical 206-bone rest frame (ZERO per-body heuristics!)
    canon_female = canon_male * FEMALE_SCALE
    # Narrower female shoulder girdle (pure X-shift, keeps 0-deg arm/hand alignment & uniform 0.955 bone scale!)
    canon_female[slot["clavicle_l"], 0] += FEMALE_CLAV_DX * 1.0
    canon_female[slot["clavicle_r"], 0] += FEMALE_CLAV_DX * -1.0
    for s_idx in range(slot["upperarm_l"], slot["thumb_03_l"] + 1):
        canon_female[s_idx, 0] += FEMALE_ARM_DX * 1.0
    for s_idx in range(slot["upperarm_r"], slot["thumb_03_r"] + 1):
        canon_female[s_idx, 0] += FEMALE_ARM_DX * -1.0

    # Pure rigid vertical-stance leg adduction about hip (thigh_l/r) + flat-sole counter-roll about ankle (foot_l/r)
    for side_s, sgn, thigh_s, ball_s, foot_s in (
        ("l", 1.0, slot["thigh_l"], slot["ball_l"], slot["foot_l"]),
        ("r", -1.0, slot["thigh_r"], slot["ball_r"], slot["foot_r"]),
    ):
        hip = canon_female[thigh_s].copy()
        R_leg = rot_z(-sgn * FEMALE_LEG_ADDUCT)
        for j in range(thigh_s, ball_s + 1):
            canon_female[j] = hip + R_leg @ (canon_female[j] - hip)
        # Keep foot sole 100% horizontal on y = 0 via ankle counter-roll on ball_l/r
        ank = canon_female[foot_s].copy()
        R_foot_flat = rot_z(+sgn * FEMALE_LEG_ADDUCT)
        canon_female[ball_s] = ank + R_foot_flat @ (canon_female[ball_s] - ank)

    return names, parents, slot, canon_male, canon_female


# -------------------------------------------------------------------------------------- GLB I/O

GLTF_DTYPE = {5121: np.uint8, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}
GLTF_WIDTH = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}


def read_glb(path: pathlib.Path) -> tuple[dict[str, Any], bytes]:
    raw = path.read_bytes()
    magic, ver, _ = struct.unpack_from("<III", raw, 0)
    if magic != 0x46546C67 or ver != 2:
        raise ValueError(f"Not a valid GLB 2.0 file: {path}")
    jl, jtype = struct.unpack_from("<II", raw, 12)
    assert jtype == 0x4E4F534A
    g = json.loads(raw[20 : 20 + jl].decode("utf-8"))
    bo = 20 + jl
    bl, btype = struct.unpack_from("<II", raw, bo)
    assert btype == 0x004E4942
    return g, raw[bo + 8 : bo + 8 + bl]


def glb_accessor(g: dict[str, Any], bdata: bytes, idx: int) -> np.ndarray:
    a = g["accessors"][idx]
    v = g["bufferViews"][a["bufferView"]]
    off = v.get("byteOffset", 0) + a.get("byteOffset", 0)
    dt = GLTF_DTYPE[a["componentType"]]
    w = GLTF_WIDTH[a["type"]]
    arr = np.frombuffer(bdata, dtype=dt, count=a["count"] * w, offset=off).copy()
    return arr if w == 1 else arr.reshape(a["count"], w)


def glb_joint_world_matrices(g: dict[str, Any], bdata: bytes) -> tuple[np.ndarray, np.ndarray, list[str], list[int]]:
    """Returns (bind_world_4x4[93], bind_pos[93,3], joint_names[93], joint_nodes[93])."""
    skin = g["skins"][0]
    jnodes: list[int] = list(skin["joints"])
    jnames = [g["nodes"][n]["name"] for n in jnodes]
    ibms = glb_accessor(g, bdata, skin["inverseBindMatrices"]).reshape(-1, 4, 4).astype(np.float64)
    # glTF MAT4 is column-major -> transpose to row-major, invert to obtain bind world matrix
    worlds = np.array([np.linalg.inv(m.T) for m in ibms], dtype=np.float64)
    pos = worlds[:, :3, 3].copy()
    return worlds, pos, jnames, jnodes


# -------------------------------------------------------------------------------------- Continuum Atlas Octahedral & Packing

def decode_octahedral_batch(u_words: np.ndarray) -> np.ndarray:
    u = (u_words & 65535).astype(np.float64) / 65535.0
    v = (u_words >> 16).astype(np.float64) / 65535.0
    fx = u * 2.0 - 1.0
    fy = v * 2.0 - 1.0
    fz = 1.0 - np.abs(fx) - np.abs(fy)
    t = np.maximum(-fz, 0.0)
    nx = fx + np.where(fx >= 0.0, -t, t)
    ny = fy + np.where(fy >= 0.0, -t, t)
    nz = fz
    n = np.stack([nx, ny, nz], axis=1)
    l = np.linalg.norm(n, axis=1, keepdims=True)
    return n / np.maximum(l, 1e-12)


def encode_octahedral_batch(normals: np.ndarray) -> np.ndarray:
    l1 = np.abs(normals[:, 0]) + np.abs(normals[:, 1]) + np.abs(normals[:, 2])
    l1 = np.where(l1 > 1e-12, l1, 1.0)
    u = normals[:, 0] / l1
    v = normals[:, 1] / l1
    z = normals[:, 2] / l1
    neg = z < 0.0
    u_neg = (1.0 - np.abs(v)) * np.where(u >= 0.0, 1.0, -1.0)
    v_neg = (1.0 - np.abs(u)) * np.where(v >= 0.0, 1.0, -1.0)
    u = np.where(neg, u_neg, u) * 0.5 + 0.5
    v = np.where(neg, v_neg, v) * 0.5 + 0.5
    qu = np.clip(np.round(u * 65535.0), 0, 65535).astype(np.uint32)
    qv = np.clip(np.round(v * 65535.0), 0, 65535).astype(np.uint32)
    return qu | (qv << np.uint32(16))


def pack_skin_words(joints_u8: np.ndarray, weights_f: np.ndarray) -> np.ndarray:
    """Packs (N,4) joint indices and float weights -> (N,2) uint32 words:
    4 uint8 weights summing strictly to 255, sorted descending, zero-weight joints forced to j[0]."""
    N = len(joints_u8)
    w = np.maximum(weights_f.astype(np.float64), 0.0)
    s = w.sum(axis=1, keepdims=True)
    w = np.where(s > 1e-9, w / np.maximum(s, 1e-9), np.array([[1.0, 0.0, 0.0, 0.0]]))
    order = np.argsort(-w, axis=1)
    row = np.arange(N)[:, None]
    js = joints_u8[row, order].astype(np.uint32)
    ws = w[row, order]

    # Quantize to uint8 summing to exactly 255 while preserving descending order!
    q = np.floor(ws * 255.0 + 0.5).astype(np.int32)
    diff = 255 - q.sum(axis=1)
    # Apply remainder to slot 0 (strongest) or adjust cleanly so descending invariant holds
    q[:, 0] += diff
    # Edge safety: ensure q is >= 0 and sorted descending
    neg_mask = (q < 0).any(axis=1) | (q[:, 0] < q[:, 1]) | (q[:, 1] < q[:, 2]) | (q[:, 2] < q[:, 3])
    if np.any(neg_mask):
        for i in np.where(neg_mask)[0]:
            wi = ws[i]
            qi = np.floor(wi * 255.0).astype(np.int32)
            rem = 255 - int(qi.sum())
            frac = wi * 255.0 - qi
            for k in np.argsort(-frac)[:rem]:
                qi[k] += 1
            o2 = np.argsort(-qi)
            qi = qi[o2]
            js[i] = js[i, o2]
            q[i] = qi
    # Force zero-weight joints to js[:, 0]
    for k in range(1, 4):
        js[:, k] = np.where(q[:, k] > 0, js[:, k], js[:, 0])
    qu = q.astype(np.uint32)
    w0 = js[:, 0] | (js[:, 1] << np.uint32(8)) | (js[:, 2] << np.uint32(16)) | (js[:, 3] << np.uint32(24))
    w1 = qu[:, 0] | (qu[:, 1] << np.uint32(8)) | (qu[:, 2] << np.uint32(16)) | (qu[:, 3] << np.uint32(24))
    return np.stack([w0, w1], axis=1)


def unpack_skin_words(skin_u32: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Unpacks (N,2) uint32 -> joints (N,4) uint8, weights (N,4) float64."""
    J = skin_u32[:, 0]
    W = skin_u32[:, 1]
    joints = np.stack([(J >> np.uint32(k * 8)) & np.uint32(255) for k in range(4)], axis=1).astype(np.uint8)
    weights = np.stack([(W >> np.uint32(k * 8)) & np.uint32(255) for k in range(4)], axis=1).astype(np.float64) / 255.0
    return joints, weights


# -------------------------------------------------------------------------------------- Clean Per-Digit Hand Skinning

def measure_source_hand_rays(
    pos: np.ndarray,
    joints: np.ndarray,
    weights: np.ndarray,
    p_old: np.ndarray,
    side: float,
) -> dict[str, dict[str, np.ndarray]]:
    """Measures exact anatomical finger rays (knuckle, pip, dip, tip) on the source hand mesh."""
    specs = FINGER_SPECS_L if side > 0 else FINGER_SPECS_R
    hand_slot = 30 if side > 0 else 57
    wrist = p_old[hand_slot]
    top_j = joints[np.arange(len(joints)), np.argmax(weights, axis=1)]

    # Measure middle fingertip from actual mesh to calibrate overall hand length
    mid_s3 = 38 if side > 0 else 65
    mid_s1 = 36 if side > 0 else 63
    mid_dir = p_old[mid_s3] - wrist
    mid_dir /= max(float(np.linalg.norm(mid_dir)), 1e-6)
    mid_verts = pos[top_j == mid_s3]
    if len(mid_verts) > 5:
        proj = (mid_verts - wrist) @ mid_dir
        hand_len = float(np.percentile(proj, 97))
    else:
        hand_len = float(np.linalg.norm(p_old[mid_s3] - wrist)) * 1.12

    rays: dict[str, dict[str, np.ndarray]] = {}
    for fname, s1, s2, s3, smc in specs:
        p1, p2, p3 = p_old[s1].copy(), p_old[s2].copy(), p_old[s3].copy()
        v_f = p3 - p1
        f_len_old = float(np.linalg.norm(v_f))
        f_dir = v_f / max(f_len_old, 1e-6)
        tip_verts = pos[top_j == s3]
        if len(tip_verts) > 4:
            t_proj = float(np.percentile((tip_verts - p3) @ f_dir, 96))
            tip = p3 + f_dir * max(0.012, min(0.045, t_proj))
        else:
            tip = p3 + f_dir * max(0.018, 0.30 * f_len_old)

        if fname == "thumb":
            # Thumb: CMC (p1) -> MCP (p2) -> IP (p3) -> tip
            rays[fname] = {
                "slots": (s1, s2, s3),
                "pts": np.array([p1, p2, p3, tip], dtype=np.float64),
            }
        else:
            # Ensure MCP knuckle sits at real anatomical depth (~47% of wrist->tip, not Tripo's distal 68%!)
            mc = p_old[smc].copy()
            ray_from_w = tip - wrist
            ray_len = float(np.linalg.norm(ray_from_w))
            cur_frac = float(np.dot(p1 - wrist, ray_from_w)) / max(ray_len * ray_len, 1e-8)
            if cur_frac > 0.56:
                # Slide MCP knuckle smoothly back along mc->p1 line to anatomical ~47-49% depth
                target_d = 0.48 * ray_len
                t_mc = float(np.dot(mc - wrist, ray_from_w / max(ray_len, 1e-6)))
                t_p1 = float(np.dot(p1 - wrist, ray_from_w / max(ray_len, 1e-6)))
                alpha = float(np.clip((target_d - t_mc) / max(t_p1 - t_mc, 1e-5), 0.25, 1.0))
                knuckle = mc + (p1 - mc) * alpha
            else:
                knuckle = p1
            # Re-place PIP and DIP cleanly at anatomical 44% and 72% along knuckle->tip if original p1 was shifted
            seg_kt = tip - knuckle
            if cur_frac > 0.56:
                pip = knuckle + seg_kt * 0.44
                dip = knuckle + seg_kt * 0.72
            else:
                pip, dip = p2, p3
            rays[fname] = {
                "slots": (s1, s2, s3),
                "mc_slot": smc,
                "pts": np.array([knuckle, pip, dip, tip], dtype=np.float64),
            }
    return rays


def point_to_polyline_dist_and_t(pts: np.ndarray, poly: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Vectorized minimum distance from pts (M,3) to 3-segment polyline poly (4,3),
    plus normalized longitudinal progress t in [-0.5..1.2] along poly[0]->poly[-1]."""
    seg_lens = np.linalg.norm(poly[1:] - poly[:-1], axis=1)
    total_len = float(seg_lens.sum())
    cum = np.concatenate([[0.0], np.cumsum(seg_lens)])

    best_d2 = np.full(len(pts), np.inf, dtype=np.float64)
    best_s = np.zeros(len(pts), dtype=np.float64)

    for k in range(3):
        a, b = poly[k], poly[k + 1]
        ab = b - a
        ab2 = float(np.dot(ab, ab))
        if ab2 < 1e-12:
            continue
        u = np.clip(((pts - a) @ ab) / ab2, 0.0, 1.0)
        closest = a + u[:, None] * ab[None, :]
        d2 = np.sum((pts - closest) ** 2, axis=1)
        better = d2 < best_d2
        best_d2 = np.where(better, d2, best_d2)
        best_s = np.where(better, cum[k] + u * seg_lens[k], best_s)

    # Also extend t smoothly behind poly[0] so palm vertices proximal to knuckle get negative t cleanly!
    root_dir = poly[1] - poly[0]
    root_dir /= max(float(np.linalg.norm(root_dir)), 1e-6)
    proj0 = (pts - poly[0]) @ root_dir
    t = np.where(proj0 < 0.0, proj0 / max(total_len, 1e-6), best_s / max(total_len, 1e-6))
    return np.sqrt(best_d2), t


def clean_hand_skin_weights(
    pos: np.ndarray,
    joints: np.ndarray,
    weights: np.ndarray,
    p_old: np.ndarray,
    rays_l: dict[str, dict[str, Any]],
    rays_r: dict[str, dict[str, Any]],
) -> tuple[np.ndarray, np.ndarray, int]:
    """Re-authors clean per-digit hand skin weights with ZERO cross-finger bleed.
    Returns (new_joints, new_weights, bleed_count_after)."""
    new_j = joints.copy()
    new_w = weights.copy()

    for side, hand_slot, lo_s, hi_s, rays in (
        (1.0, 30, 30, 49, rays_l),
        (-1.0, 57, 57, 76, rays_r),
    ):
        is_hand_slot = (new_j >= lo_s) & (new_j <= hi_s)
        w_hand_total = np.where(is_hand_slot, new_w, 0.0).sum(axis=1)
        idx = np.where(w_hand_total > 0.01)[0]
        if len(idx) == 0:
            continue

        h_pts = pos[idx]
        M = len(idx)
        fnames = ["thumb", "index", "middle", "ring", "pinky"]
        dists = np.empty((5, M), dtype=np.float64)
        ts = np.empty((5, M), dtype=np.float64)
        for fi, fn in enumerate(fnames):
            d, t = point_to_polyline_dist_and_t(h_pts, rays[fn]["pts"])
            dists[fi] = d
            ts[fi] = t

        # Bias thumb slightly tighter so palm vertices near index knuckle don't accidentally jump to thumb
        eff_dists = dists.copy()
        eff_dists[0] += np.where(ts[0] < 0.05, 0.012, 0.0)
        best_fi = np.argmin(eff_dists, axis=0)
        row = np.arange(M)
        best_t = ts[best_fi, row]
        best_d = dists[best_fi, row]

        # Build clean per-vertex skin rows: preserve any non-hand wrist weight (e.g., lowerarm_twist_02)
        for vi_local in range(M):
            v = int(idx[vi_local])
            wh = float(w_hand_total[v])
            # Collect non-hand influences
            other: list[tuple[int, float]] = []
            for k in range(4):
                jk = int(joints[v, k])
                wk = float(weights[v, k])
                if wk > 1e-6 and not (lo_s <= jk <= hi_s):
                    other.append((jk, wk))

            fi = int(best_fi[vi_local])
            t = float(best_t[vi_local])
            d = float(best_d[vi_local])
            s1, s2, s3 = rays[fnames[fi]]["slots"]

            if fi == 0:  # Thumb
                if t <= -0.12 or d > 0.042:
                    hand_pairs = [(hand_slot, wh)]
                else:
                    t_cmc = smoothstep_scalar(-0.12, 0.20, t)
                    t_mcp = smoothstep_scalar(0.28, 0.54, t)
                    t_ip = smoothstep_scalar(0.58, 0.82, t)
                    c_h = wh * (1.0 - t_cmc)
                    c_1 = wh * t_cmc * (1.0 - t_mcp)
                    c_2 = wh * t_cmc * t_mcp * (1.0 - t_ip)
                    c_3 = wh * t_cmc * t_mcp * t_ip
                    hand_pairs = [(slot_i, c) for slot_i, c in ((hand_slot, c_h), (s1, c_1), (s2, c_2), (s3, c_3)) if c > 1e-5]
            else:  # Index, middle, ring, pinky
                if t <= -0.06 or d > 0.038:
                    hand_pairs = [(hand_slot, wh)]
                else:
                    t_mcp = smoothstep_scalar(-0.06, 0.24, t)
                    t_pip = smoothstep_scalar(0.32, 0.56, t)
                    t_dip = smoothstep_scalar(0.60, 0.82, t)
                    c_h = wh * (1.0 - t_mcp)
                    c_1 = wh * t_mcp * (1.0 - t_pip)
                    c_2 = wh * t_mcp * t_pip * (1.0 - t_dip)
                    c_3 = wh * t_mcp * t_pip * t_dip
                    hand_pairs = [(slot_i, c) for slot_i, c in ((hand_slot, c_h), (s1, c_1), (s2, c_2), (s3, c_3)) if c > 1e-5]

            merged: dict[int, float] = {}
            for jk, wk in other + hand_pairs:
                merged[jk] = merged.get(jk, 0.0) + wk
            top = sorted(merged.items(), key=lambda kv: -kv[1])[:4]
            tot = sum(val for _, val in top) or 1.0
            new_j[v] = top[0][0]
            new_w[v] = 0.0
            for k, (jk, wk) in enumerate(top):
                new_j[v, k] = jk
                new_w[v, k] = wk / tot

    # Measure residual cross-finger bleed (MUST be 0!)
    bleed = count_cross_finger_bleed(new_j, new_w)
    return new_j, new_w, bleed


def count_cross_finger_bleed(joints: np.ndarray, weights: np.ndarray) -> int:
    # Map every joint slot 0..92 to digit ID (0 = non-finger, 1..5 = L thumb..pinky, 6..10 = R thumb..pinky)
    lut = np.zeros(256, dtype=np.int8)
    for d_id, (_, s1, s2, s3, smc) in enumerate(FINGER_SPECS_L, start=1):
        for s in (s1, s2, s3) + ((smc,) if smc is not None else ()):
            lut[s] = d_id
    for d_id, (_, s1, s2, s3, smc) in enumerate(FINGER_SPECS_R, start=6):
        for s in (s1, s2, s3) + ((smc,) if smc is not None else ()):
            lut[s] = d_id
    d = lut[joints]
    act = (weights > 0.005) & (d > 0)
    # Count vertices where >= 2 distinct nonzero digits appear
    d_eff = np.where(act, d, 0)
    d_max = d_eff.max(axis=1)
    d_min = np.where(act, d, 99).min(axis=1)
    return int(np.sum((d_max > 0) & (d_min < 99) & (d_max != d_min)))


# -------------------------------------------------------------------------------------- Compute M_align[0..92]

def compute_alignment_field(
    p_old: np.ndarray,
    p_canon: np.ndarray,
    slot: dict[str, int],
    sex: str,
    rays_l: dict[str, dict[str, Any]],
    rays_r: dict[str, dict[str, Any]],
    sole_old_l: float,
    sole_old_r: float,
) -> tuple[np.ndarray, np.ndarray]:
    """Computes smooth 4x4 affine bone-alignment transforms M_align[93,4,4] from p_old -> p_canon,
    plus delta_head (3,) rigid head/face shift."""
    M = np.zeros((93, 4, 4), dtype=np.float64)
    for j in range(93):
        M[j] = np.eye(4, dtype=np.float64)

    # 1. Shared upright torso column (pelvis -> neck_01): pure Y-scale + linear X/Z shear along Y, radial girth = 1.0!
    pelv_o, n1_o = p_old[slot["pelvis"]], p_old[slot["neck_01"]]
    pelv_c, n1_c = p_canon[slot["pelvis"]], p_canon[slot["neck_01"]]
    dy_o = max(float(n1_o[1] - pelv_o[1]), 0.20)
    dy_c = float(n1_c[1] - pelv_c[1])
    sy_torso = float(np.clip(dy_c / dy_o, 0.85, 1.15))
    # Linear X/Z shear so pelvis maps to pelv_c and neck_01 maps to n1_c with zero tilt/squash!
    sh_xy = float((n1_c[0] - pelv_c[0]) - (n1_o[0] - pelv_o[0])) / dy_o
    sh_zy = float((n1_c[2] - pelv_c[2]) - (n1_o[2] - pelv_o[2])) / dy_o
    A_torso = np.array([
        [1.0, sh_xy, 0.0],
        [0.0, sy_torso, 0.0],
        [0.0, sh_zy, 1.0],
    ], dtype=np.float64)
    t_torso = pelv_c - A_torso @ pelv_o
    M_torso = make_affine(A_torso, t_torso)
    for jname in ("pelvis", "spine_01", "spine_02", "spine_03", "spine_04", "spine_05", "neck_01"):
        M[slot[jname]] = M_torso

    # 2. 100% rigid head + 13 FACIAL_* translation anchored by true orbital center onto BodyParts3D skull orbits!
    eye_old = 0.5 * (p_old[slot["FACIAL_L_Eye"]] + p_old[slot["FACIAL_R_Eye"]])
    eye_canon = CANON_EYE_FEMALE if sex == "female" else CANON_EYE_MALE
    delta_head = eye_canon - eye_old
    M_head = make_affine(np.eye(3, dtype=np.float64), delta_head)
    for j in range(slot["head"], slot["FACIAL_R_Brow"] + 1):
        M[j] = M_head

    # 3. Smooth neck_02 bridge between M_torso (at neck_01) and M_head (at head)
    n2_o = p_old[slot["neck_02"]]
    n2_c = p_canon[slot["neck_02"]]
    A_n2 = 0.5 * (A_torso + np.eye(3, dtype=np.float64))
    t_n2 = 0.5 * ((M_torso[:3, :3] @ n2_o + M_torso[:3, 3]) + (n2_o + delta_head)) - A_n2 @ n2_o
    M[slot["neck_02"]] = make_affine(A_n2, t_n2)

    # 4. Clavicles, Upper Arms, Lower Arms, Hands & All 38 Finger Joints (L & R)
    for side_s, sgn, rays, fspecs in (
        ("l", 1.0, rays_l, FINGER_SPECS_L),
        ("r", -1.0, rays_r, FINGER_SPECS_R),
    ):
        clv = slot[f"clavicle_{side_s}"]
        uam = slot[f"upperarm_{side_s}"]
        ut1 = slot[f"upperarm_twist_01_{side_s}"]
        ut2 = slot[f"upperarm_twist_02_{side_s}"]
        lam = slot[f"lowerarm_{side_s}"]
        lt1 = slot[f"lowerarm_twist_01_{side_s}"]
        lt2 = slot[f"lowerarm_twist_02_{side_s}"]
        hnd = slot[f"hand_{side_s}"]

        # Clavicle bridges neck_01 -> upperarm smoothly with radial girth 1.0
        M[clv] = make_segment_affine(p_old[slot["neck_01"]], p_old[uam], p_canon[slot["neck_01"]], p_canon[uam], radial=1.0, axial_clamp=(0.82, 1.22))
        # Upper arm + both twists share exact humerus alignment
        M_uam = make_segment_affine(p_old[uam], p_old[lam], p_canon[uam], p_canon[lam], radial=1.0, axial_clamp=(0.80, 1.25))
        M[uam] = M[ut1] = M[ut2] = M_uam

        # Hand: ONE unified solid orthonormal frame (wrist -> middle tip, pinky -> index) with gentle uniform hand scale.
        # Moving the entire hand + all 5 digits as one solid non-shearing frame eliminates any thumb/knuckle skin fold
        # while placing every palm & finger cleanly around the 206-bone BodyParts3D hand skeleton!
        mid_tip_o = rays["middle"]["pts"][3]
        idx_k_o = rays["index"]["pts"][0]
        pnk_k_o = rays["pinky"]["pts"][0]
        F_old, len_o = make_hand_frame(p_old[hnd], mid_tip_o, idx_k_o, pnk_k_o, sgn)

        mid_s2, mid_s3 = (37, 38) if sgn > 0 else (64, 65)
        idx_s1 = 32 if sgn > 0 else 59
        pnk_s1 = 40 if sgn > 0 else 67
        mid_tip_c = p_canon[mid_s3] + (p_canon[mid_s3] - p_canon[mid_s2]) * 0.72
        F_can, len_c = make_hand_frame(p_canon[hnd], mid_tip_c, p_canon[idx_s1], p_canon[pnk_s1], sgn)

        s_hand = float(np.clip(len_c / max(len_o, 1e-5), 0.90, 1.12))
        R_hand = F_can @ F_old.T
        A_hand = s_hand * R_hand
        t_hand = p_canon[hnd] - A_hand @ p_old[hnd]
        M_hand = make_affine(A_hand, t_hand)
        M[hnd] = M_hand
        for fname, s1, s2, s3, smc in fspecs:
            if smc is not None:
                M[smc] = M_hand
            M[s1] = M[s2] = M[s3] = M_hand

        # Forearm: distribute the pronation/roll delta smoothly from elbow -> twist_02 (proximal) -> twist_01 (distal) -> hand
        # so bare forearms never suffer a candy-wrapper pinch at the wrist crease (even on 46-deg rotated source hands!).
        M_lam_base = make_segment_affine(p_old[lam], p_old[hnd], p_canon[lam], p_canon[hnd], radial=1.0, axial_clamp=(0.80, 1.25))
        R_lam = polar_rotation(M_lam_base[:3, :3])
        v_fa_c = p_canon[hnd] - p_canon[lam]
        fa_len_c = max(float(np.linalg.norm(v_fa_c)), 1e-6)
        d_fa_c = v_fa_c / fa_len_c
        # Extract pure axial twist angle around d_fa_c between R_lam and R_hand
        R_rel = R_hand @ R_lam.T
        q_rel = mat3_to_quat(R_rel)
        # Swing-twist decomposition about d_fa_c: project quaternion vector part onto forearm axis
        proj_ax = float(np.dot(q_rel[:3], d_fa_c))
        twist_ang = 2.0 * math.atan2(proj_ax, float(q_rel[3]))
        # Normalize twist_ang to [-pi, pi]
        if twist_ang > math.pi:
            twist_ang -= 2.0 * math.pi
        elif twist_ang < -math.pi:
            twist_ang += 2.0 * math.pi

        def forearm_at_roll(frac: float, anchor_old: np.ndarray, anchor_new: np.ndarray) -> np.ndarray:
            ang = twist_ang * frac
            c_a, s_a = math.cos(ang), math.sin(ang)
            kx, ky, kz = float(d_fa_c[0]), float(d_fa_c[1]), float(d_fa_c[2])
            K = np.array([[0.0, -kz, ky], [kz, 0.0, -kx], [-ky, kx, 0.0]], dtype=np.float64)
            R_tw = np.eye(3, dtype=np.float64) + s_a * K + (1.0 - c_a) * (K @ K)
            A_tw = R_tw @ M_lam_base[:3, :3]
            t_tw = anchor_new - A_tw @ anchor_old
            return make_affine(A_tw, t_tw)

        # Anchoring all three at (p_old[lam], p_canon[lam]) fixes BOTH elbow AND wrist on d_fa_c to 0.000 mm!
        M[lam] = forearm_at_roll(0.10, p_old[lam], p_canon[lam])
        M[lt2] = forearm_at_roll(0.45, p_old[lam], p_canon[lam])
        M[lt1] = forearm_at_roll(0.82, p_old[lam], p_canon[lam])

    # 5. Lower Limbs (thigh, calf, foot, ball) L & R
    for side_s, sole_old in (("l", sole_old_l), ("r", sole_old_r)):
        th = slot[f"thigh_{side_s}"]
        tt1 = slot[f"thigh_twist_01_{side_s}"]
        tt2 = slot[f"thigh_twist_02_{side_s}"]
        cf = slot[f"calf_{side_s}"]
        ct1 = slot[f"calf_twist_01_{side_s}"]
        ct2 = slot[f"calf_twist_02_{side_s}"]
        ft = slot[f"foot_{side_s}"]
        bl = slot[f"ball_{side_s}"]

        M_th = make_segment_affine(p_old[th], p_old[cf], p_canon[th], p_canon[cf], radial=1.0, axial_clamp=(0.82, 1.22))
        M[th] = M[tt1] = M[tt2] = M_th
        M_cf = make_segment_affine(p_old[cf], p_old[ft], p_canon[cf], p_canon[ft], radial=1.0, axial_clamp=(0.82, 1.22))
        M[cf] = M[ct1] = M[ct2] = M_cf

        # Foot & ball: keep sole strictly flat & grounded at y = 0.004 while meeting ankle seam exactly at p_canon[ft]!
        v_fo = p_old[bl] - p_old[ft]
        v_fc = p_canon[bl] - p_canon[ft]
        # Pure yaw alignment in horizontal XZ plane so boot sole NEVER tilts out of the floor plane!
        yaw_o = math.atan2(float(v_fo[0]), float(v_fo[2]))
        yaw_c = math.atan2(float(v_fc[0]), float(v_fc[2]))
        dyaw = yaw_c - yaw_o
        cy, sy = math.cos(dyaw), math.sin(dyaw)
        R_yaw = np.array([[cy, 0.0, sy], [0.0, 1.0, 0.0], [-sy, 0.0, cy]], dtype=np.float64)
        h_old = max(float(p_old[ft][1] - sole_old), 0.045)
        h_new = max(float(p_canon[ft][1] - 0.004), 0.055)
        s_fy = float(np.clip(h_new / h_old, 0.78, 1.32))
        s_fxz = float(np.clip(math.hypot(v_fc[0], v_fc[2]) / max(math.hypot(v_fo[0], v_fo[2]), 0.05), 0.84, 1.18))
        A_ft = np.diag([s_fxz, s_fy, s_fxz]) @ R_yaw
        t_ft = p_canon[ft] - A_ft @ p_old[ft]
        M_ft = make_affine(A_ft, t_ft)
        M[ft] = M[bl] = M_ft

    return M, delta_head


def apply_alignment_field(
    pos: np.ndarray,
    norm: np.ndarray,
    joints: np.ndarray,
    weights: np.ndarray,
    M: np.ndarray,
) -> tuple[np.ndarray, np.ndarray]:
    """Vectorized LBS deformation of positions (V,3) and normals (V,3) through M[93,4,4]."""
    A = M[:, :3, :3]  # (93,3,3)
    t = M[:, :3, 3]   # (93,3)
    # Normal matrix = inverse-transpose of A
    A_invT = np.array([np.linalg.inv(a).T for a in A], dtype=np.float64)

    V = len(pos)
    out_p = np.zeros((V, 3), dtype=np.float64)
    out_n = np.zeros((V, 3), dtype=np.float64)
    # Process in 128k-vertex chunks so peak RAM stays modest on 1M-vertex meshes
    chunk = 131072
    for s in range(0, V, chunk):
        e = min(s + chunk, V)
        p_c = pos[s:e]
        n_c = norm[s:e]
        j_c = joints[s:e]
        w_c = weights[s:e]
        acc_p = np.zeros_like(p_c)
        acc_n = np.zeros_like(n_c)
        for k in range(4):
            wk = w_c[:, k]
            nz = wk > 1e-7
            if not np.any(nz):
                continue
            jk = j_c[nz, k]
            pk = p_c[nz]
            nk = n_c[nz]
            tp = np.einsum("nij,nj->ni", A[jk], pk) + t[jk]
            tn = np.einsum("nij,nj->ni", A_invT[jk], nk)
            acc_p[nz] += wk[nz, None] * tp
            acc_n[nz] += wk[nz, None] * tn
        out_p[s:e] = acc_p
        out_n[s:e] = acc_n

    nlen = np.linalg.norm(out_n, axis=1, keepdims=True)
    out_n /= np.maximum(nlen, 1e-12)
    return out_p, out_n


# -------------------------------------------------------------------------------------- Conform Atlas (.bin.gz)

def conform_atlas(
    atlas_gz_in: pathlib.Path,
    atlas_gz_out: pathlib.Path,
    manifest: dict[str, Any],
    M_align: np.ndarray,
    p_old: np.ndarray,
    rays_l: dict[str, dict[str, Any]] | None,
    rays_r: dict[str, dict[str, Any]] | None,
    is_garment: bool,
) -> dict[str, Any]:
    """Conforms a single-type continuum v3 atlas.bin.gz in-place cleanly while preserving ALL v3 invariants."""
    raw_in = gzip.decompress(atlas_gz_in.read_bytes())
    words = np.frombuffer(raw_in, dtype=np.uint32).copy()
    floats = words.view(np.float32)

    assert int(words[H_MAGIC]) == CONTINUUM_ATLAS_MAGIC
    assert int(words[H_VERSION]) == CONTINUUM_ATLAS_VERSION
    assert int(words[H_TYPE_COUNT]) == 1

    types_at = int(words[H_TYPES_AT])
    clusters_at = int(words[H_CLUSTERS_AT])
    cluster_count = int(words[H_CLUSTER_COUNT])
    vertices_at = int(words[H_VERTICES_AT])
    vertex_count = int(words[H_VERTEX_COUNT])
    indices_at = int(words[H_INDICES_AT])
    skin_at = int(words[H_SKIN])
    group_parts_at = int(words[H_GROUP_PARTS])

    old_low = floats[types_at + T_LOW : types_at + T_LOW + 3].astype(np.float64).copy()
    old_span = float(floats[types_at + T_SPAN])

    # 1. Decode all vertices (cluster + far-body) and skin stream
    v_block = words[vertices_at : vertices_at + vertex_count * CONTINUUM_VERTEX_WORDS].reshape(vertex_count, 4)
    qx = (v_block[:, 0] & np.uint32(65535)).astype(np.float64)
    qy = (v_block[:, 0] >> np.uint32(16)).astype(np.float64)
    qz = (v_block[:, 1] & np.uint32(65535)).astype(np.float64)
    high_half = v_block[:, 1] & np.uint32(0xFFFF0000)
    pos_old = np.stack([
        old_low[0] + (qx / 65535.0) * old_span,
        old_low[1] + (qy / 65535.0) * old_span,
        old_low[2] + (qz / 65535.0) * old_span,
    ], axis=1)
    norm_old = decode_octahedral_batch(v_block[:, 2])

    skin_u32 = words[skin_at : skin_at + vertex_count * 2].reshape(vertex_count, 2)
    joints, weights = unpack_skin_words(skin_u32)

    bleed_after = 0
    if not is_garment and rays_l is not None and rays_r is not None:
        joints, weights, bleed_after = clean_hand_skin_weights(pos_old, joints, weights, p_old, rays_l, rays_r)
        assert bleed_after == 0, f"Expected 0 cross-finger bleed, got {bleed_after}"
        skin_u32[:] = pack_skin_words(joints, weights)

    # 2. Deform all positions & normals via M_align[0..92]
    pos_new, norm_new = apply_alignment_field(pos_old, norm_old, joints, weights, M_align)

    # 3. Re-quantize vertices cleanly into tight new [low, span]
    p_min = pos_new.min(axis=0)
    p_max = pos_new.max(axis=0)
    new_low = p_min.astype(np.float32)
    new_span = np.float32(max(float((p_max - p_min).max()), 1e-5) * 1.0005)
    inv_span = 65535.0 / float(new_span)
    nqx = np.clip(np.round((pos_new[:, 0] - float(new_low[0])) * inv_span), 0, 65535).astype(np.uint32)
    nqy = np.clip(np.round((pos_new[:, 1] - float(new_low[1])) * inv_span), 0, 65535).astype(np.uint32)
    nqz = np.clip(np.round((pos_new[:, 2] - float(new_low[2])) * inv_span), 0, 65535).astype(np.uint32)
    v_block[:, 0] = nqx | (nqy << np.uint32(16))
    v_block[:, 1] = nqz | high_half
    v_block[:, 2] = encode_octahedral_batch(norm_new)

    floats[types_at + T_LOW : types_at + T_LOW + 3] = new_low
    floats[types_at + T_SPAN] = new_span

    # 4. Update cluster cull spheres & bit-identical group LOD / parentLod spheres!
    # Compute singular-value max stretch per bone so transformed group spheres stay conservative
    bone_stretch = np.array([float(np.linalg.svd(M_align[j, :3, :3], compute_uv=False).max()) for j in range(93)], dtype=np.float64)
    whole_stretch = float(bone_stretch.max())
    c_u32 = words[clusters_at : clusters_at + cluster_count * CONTINUUM_CLUSTER_WORDS].reshape(cluster_count, 16)
    c_f32 = c_u32.view(np.float32)

    # Per-cluster conformed cull spheres
    cull_spheres = np.zeros((cluster_count, 4), dtype=np.float64)
    levels = ((c_u32[:, 15] >> np.uint32(8)) & np.uint32(255)).astype(np.int32)
    parts = (c_u32[:, 15] >> np.uint32(16)).astype(np.int32)
    tris = (c_u32[:, 15] & np.uint32(255)).astype(np.int32)
    firsts = c_u32[:, 14].astype(np.int64)

    for k in range(cluster_count):
        f0 = int(firsts[k])
        n_idx = int(tris[k]) * 3
        v_ids = words[indices_at + f0 : indices_at + f0 + n_idx]
        pts_k = pos_new[v_ids]
        lo_k = pts_k.min(axis=0)
        hi_k = pts_k.max(axis=0)
        ctr_k = 0.5 * (lo_k + hi_k)
        rad_k = float(np.linalg.norm(pts_k - ctr_k[None, :], axis=1).max()) + 0.012
        cull_spheres[k, :3] = ctr_k
        cull_spheres[k, 3] = rad_k
        c_f32[k, 8:12] = cull_spheres[k].astype(np.float32)

    # Collect unique group keys BEFORE mutating lod/parentLod so bit-identity holds 100%!
    # Key: (w0, w1, w2, w3, errWord, leadPart) -> transformed sphere [cx, cy, cz, r]
    group_spheres: dict[tuple[int, int, int, int, int], np.ndarray] = {}
    cluster_lod_key: list[tuple[int, int, int, int, int] | None] = [None] * cluster_count
    cluster_par_key: list[tuple[int, int, int, int, int] | None] = [None] * cluster_count

    def transform_sphere_by_lead(s_f: np.ndarray, lead: int) -> np.ndarray:
        c = s_f[:3].astype(np.float64)
        r = float(s_f[3])
        if lead < 93:
            c2 = M_align[lead, :3, :3] @ c + M_align[lead, :3, 3]
            r2 = max(r * bone_stretch[lead], 1e-4) + 0.005
        else:
            c2 = M_align[1, :3, :3] @ c + M_align[1, :3, 3]
            r2 = max(r * whole_stretch, 1e-4) + 0.015
        return np.array([c2[0], c2[1], c2[2], r2], dtype=np.float64)

    for k in range(cluster_count):
        if group_parts_at > 0:
            gp = int(words[group_parts_at + k])
            lod_lead = gp & 65535
            par_lead = gp >> 16
        else:
            lod_lead = int(parts[k])
            par_lead = int(parts[k])

        if levels[k] == 0:
            # Finest cluster LOD sphere is its own tight cull sphere
            c_f32[k, 0:4] = cull_spheres[k].astype(np.float32)
        else:
            lkey = (int(c_u32[k, 0]), int(c_u32[k, 1]), int(c_u32[k, 2]), int(c_u32[k, 3]), int(c_u32[k, 12]))
            cluster_lod_key[k] = lkey
            if lkey not in group_spheres:
                group_spheres[lkey] = transform_sphere_by_lead(c_f32[k, 0:4], lod_lead)
            # Ensure group sphere covers this cluster's cull sphere
            gs = group_spheres[lkey]
            need = float(np.linalg.norm(cull_spheres[k, :3] - gs[:3])) + float(cull_spheres[k, 3])
            if need > gs[3]:
                gs[3] = need

        if float(c_f32[k, 13]) < 1e29:
            pkey = (int(c_u32[k, 4]), int(c_u32[k, 5]), int(c_u32[k, 6]), int(c_u32[k, 7]), int(c_u32[k, 13]))
            cluster_par_key[k] = pkey
            if pkey not in group_spheres:
                group_spheres[pkey] = transform_sphere_by_lead(c_f32[k, 4:8], par_lead)
            ps = group_spheres[pkey]
            need = float(np.linalg.norm(cull_spheres[k, :3] - ps[:3])) + float(cull_spheres[k, 3])
            if need > ps[3]:
                ps[3] = need

    # Bottom-up child-in-parent containment pass across levels
    for lv in sorted(set(levels.tolist())):
        for k in np.where(levels == lv)[0]:
            pkey = cluster_par_key[k]
            if pkey is None:
                continue
            child_s = cull_spheres[k] if lv == 0 else group_spheres[cluster_lod_key[k]]
            ps = group_spheres[pkey]
            need = float(np.linalg.norm(child_s[:3] - ps[:3])) + float(child_s[3])
            if need > ps[3]:
                ps[3] = need

    # Write bit-identical float32 group spheres back into every cluster record!
    group_spheres_f32 = {k: v.astype(np.float32) for k, v in group_spheres.items()}
    for k in range(cluster_count):
        if cluster_lod_key[k] is not None:
            c_f32[k, 0:4] = group_spheres_f32[cluster_lod_key[k]]
        if cluster_par_key[k] is not None:
            c_f32[k, 4:8] = group_spheres_f32[cluster_par_key[k]]
        else:
            # Root cluster: parentLod = lod
            c_f32[k, 4:8] = c_f32[k, 0:4]

    # 5. Recompute type.sphere strictly enclosing all vertices and all cluster spheres (+ inflateMax + 0.015)
    inflate_max = float(manifest.get("chain", {}).get("inflateMax", 0.02))
    type_ctr = 0.5 * (p_min + p_max)
    type_rad = float(np.linalg.norm(pos_new - type_ctr[None, :], axis=1).max())
    for s_off in (0, 4, 8):
        sc = c_f32[:, s_off : s_off + 3].astype(np.float64)
        sr = c_f32[:, s_off + 3].astype(np.float64)
        ext = float((np.linalg.norm(sc - type_ctr[None, :], axis=1) + sr).max())
        type_rad = max(type_rad, ext)
    type_rad += inflate_max + 0.015
    floats[types_at + T_SPHERE : types_at + T_SPHERE + 3] = type_ctr.astype(np.float32)
    floats[types_at + T_SPHERE + 3] = np.float32(type_rad)

    # 6. Update splat centre & radii from far-body vertices (keeping area ratio intact)
    chain_v0 = int(words[types_at + T_CHAIN_VERTICES])
    chain_vn = int(words[types_at + T_CHAIN_VERTEX_COUNT])
    far_pts = pos_new[chain_v0 : chain_v0 + chain_vn] if chain_vn > 0 else pos_new
    f_lo, f_hi = far_pts.min(axis=0), far_pts.max(axis=0)
    splat_ctr = 0.5 * (f_lo + f_hi)
    splat_rx = float(0.5 * max(f_hi[0] - f_lo[0], f_hi[2] - f_lo[2])) * 0.52
    splat_ry = float(0.5 * (f_hi[1] - f_lo[1]))
    # Keep sensible aspect (rx < ry for standing person)
    if not is_garment:
        splat_rx = min(splat_rx, splat_ry * 0.65)
    floats[types_at + T_SPLAT_RX] = np.float32(splat_rx)
    floats[types_at + T_SPLAT_RY] = np.float32(splat_ry)
    floats[types_at + T_SPLAT_CENTRE : types_at + T_SPLAT_CENTRE + 3] = splat_ctr.astype(np.float32)

    # 7. Recompute manifest.rig.spheres[0..92] from all conformed vertices weighted > 0 on each joint
    rig_spheres: list[list[float]] = []
    for j in range(93):
        mask = ((joints == j) & (weights > 1e-5)).any(axis=1)
        if not np.any(mask):
            rig_spheres.append([0.0, 0.0, 0.0, -1.0])
        else:
            jp = pos_new[mask]
            jlo, jhi = jp.min(axis=0), jp.max(axis=0)
            jc = 0.5 * (jlo + jhi)
            jr = float(np.linalg.norm(jp - jc[None, :], axis=1).max()) + inflate_max + 0.01
            rig_spheres.append([round(float(jc[0]), 5), round(float(jc[1]), 5), round(float(jc[2]), 5), round(jr, 5)])

    # Write updated atlas.bin.gz and return updated receipt & metrics
    raw_out = words.tobytes()
    gz_out = gzip.compress(raw_out, compresslevel=9)
    atlas_gz_out.write_bytes(gz_out)

    # Measure full-mesh sole heights & cranial landmarks on own cluster vertices (0..chain_v0), matching gltf.js!
    own_p = pos_new[:chain_v0] if chain_v0 > 0 else pos_new
    own_j = joints[:chain_v0] if chain_v0 > 0 else joints
    own_w = weights[:chain_v0] if chain_v0 > 0 else weights
    fl_w = np.where((own_j == 83) | (own_j == 84), own_w, 0.0).sum(axis=1)
    fr_w = np.where((own_j == 91) | (own_j == 92), own_w, 0.0).sum(axis=1)
    full_sole_l = float(own_p[fl_w >= 0.5, 1].min()) if np.any(fl_w >= 0.5) else float(own_p[:, 1].min())
    full_sole_r = float(own_p[fr_w >= 0.5, 1].min()) if np.any(fr_w >= 0.5) else float(own_p[:, 1].min())

    head_w = np.where((own_j >= 9) & (own_j <= 22), own_w, 0.0).sum(axis=1)
    head_pts = own_p[head_w >= 0.5]
    crown_y = float(head_pts[:, 1].max()) if len(head_pts) else float(own_p[:, 1].max())
    skull_mid_z = 0.5 * (float(np.percentile(head_pts[:, 2], 95)) + float(np.percentile(head_pts[:, 2], 5))) if len(head_pts) else 0.0

    return {
        "bytes": len(raw_out),
        "sha256": hashlib.sha256(raw_out).hexdigest(),
        "gzip": {
            "file": "atlas.bin.gz",
            "bytes": len(gz_out),
            "sha256": hashlib.sha256(gz_out).hexdigest(),
        },
        "rig_spheres": rig_spheres,
        "splat_centre": [round(float(x), 5) for x in splat_ctr],
        "splat_rx": round(float(splat_rx), 5),
        "splat_ry": round(float(splat_ry), 5),
        "bleed_after": bleed_after,
        "full_sole_l": full_sole_l,
        "full_sole_r": full_sole_r,
        "crown_y": crown_y,
        "skull_mid_z": skull_mid_z,
    }


# -------------------------------------------------------------------------------------- Conform body.glb & Retarget Clips

def conform_body_glb(
    glb_in: pathlib.Path,
    glb_out: pathlib.Path,
    M_align: np.ndarray,
    p_old: np.ndarray,
    p_canon: np.ndarray,
    delta_head: np.ndarray,
    rays_l: dict[str, dict[str, Any]],
    rays_r: dict[str, dict[str, Any]],
    parents: list[int],
    slot: dict[str, int],
) -> dict[str, Any]:
    """Conforms body.glb stand-in mesh, 93-joint canonical hierarchy, inverseBindMatrices,
    and retargets Idle/Walk/Brace onto CANON_206 with 0-deg straight bind finger tracks."""
    g, bdata = read_glb(glb_in)
    old_worlds, _, jnames, jnodes = glb_joint_world_matrices(g, bdata)
    node_to_slot = {n: s for s, n in enumerate(jnodes)}
    prim = g["meshes"][0]["primitives"][0]
    attrs = prim["attributes"]

    pos_old = glb_accessor(g, bdata, attrs["POSITION"]).astype(np.float64)
    norm_old = glb_accessor(g, bdata, attrs["NORMAL"]).astype(np.float64)
    col_old = glb_accessor(g, bdata, attrs["COLOR_0"]).astype(np.float32)
    jnt_old = glb_accessor(g, bdata, attrs["JOINTS_0"]).astype(np.uint8)
    wgt_old = glb_accessor(g, bdata, attrs["WEIGHTS_0"]).astype(np.float64)
    idx_old = glb_accessor(g, bdata, prim["indices"])

    # 1. Clean hand skin weights & deform stand-in mesh identically to atlas.bin.gz
    jnt_new, wgt_new, bleed = clean_hand_skin_weights(pos_old, jnt_old, wgt_old, p_old, rays_l, rays_r)
    assert bleed == 0, f"Stand-in mesh cross-finger bleed = {bleed}"
    pos_new, norm_new = apply_alignment_field(pos_old, norm_old, jnt_new, wgt_new, M_align)

    # 2. Build canonical bind-pose world matrices W_new_rest[0..92]
    #    - World positions = CANON_206[j] (and FACIAL_* 10..22 = p_old[j] + delta_head!)
    #    - World rotations = R_align_rot[j] @ W_old_rest_rot[j] so non-finger clips map cleanly via W_new(t) = W_old(t)!
    p_new = p_canon.copy()
    for f_slot in range(slot["FACIAL_C_Jaw"], slot["FACIAL_R_Brow"] + 1):
        p_new[f_slot] = p_old[f_slot] + delta_head

    R_align_rot = np.array([polar_rotation(M_align[j, :3, :3]) for j in range(93)], dtype=np.float64)
    new_worlds = np.zeros((93, 4, 4), dtype=np.float64)
    for j in range(93):
        new_worlds[j] = np.eye(4, dtype=np.float64)
        new_worlds[j, :3, :3] = R_align_rot[j] @ old_worlds[j, :3, :3]
        new_worlds[j, :3, 3] = p_new[j]

    # Compute full node parent map & topological order for ALL glTF nodes
    n_nodes = len(g["nodes"])
    node_parent: dict[int, int] = {}
    for pi, nd in enumerate(g["nodes"]):
        for ci in nd.get("children", []):
            node_parent[ci] = pi
    order: list[int] = []
    visited = set()

    def dfs(ni: int) -> None:
        if ni in visited:
            return
        visited.add(ni)
        order.append(ni)
        for ci in g["nodes"][ni].get("children", []):
            dfs(ci)

    for ni in range(n_nodes):
        if ni not in node_parent:
            dfs(ni)

    # Read original rest local T/R for every node
    orig_t = [np.array(nd.get("translation", [0.0, 0.0, 0.0]), dtype=np.float64) for nd in g["nodes"]]
    orig_r = [np.array(nd.get("rotation", [0.0, 0.0, 0.0, 1.0]), dtype=np.float64) for nd in g["nodes"]]
    for q in orig_r:
        q /= max(float(np.linalg.norm(q)), 1e-12)

    # Compute original world matrices for all nodes
    orig_node_w = [np.eye(4, dtype=np.float64) for _ in range(n_nodes)]
    for ni in order:
        lm = np.eye(4, dtype=np.float64)
        lm[:3, :3] = quat_to_mat3(orig_r[ni])
        lm[:3, 3] = orig_t[ni]
        orig_node_w[ni] = (orig_node_w[node_parent[ni]] @ lm) if ni in node_parent else lm

    # New world matrices for all nodes (joint nodes use new_worlds[slot], non-joint root/mesh nodes keep orig_node_w)
    new_node_w = [orig_node_w[ni].copy() for ni in range(n_nodes)]
    for s, ni in enumerate(jnodes):
        new_node_w[ni] = new_worlds[s].copy()

    # Recompute local translation & rotation for every node from new_node_w
    new_t = [np.zeros(3, dtype=np.float64) for _ in range(n_nodes)]
    new_r = [np.array([0.0, 0.0, 0.0, 1.0], dtype=np.float64) for _ in range(n_nodes)]
    new_nodes = [dict(nd) for nd in g["nodes"]]
    for ni in order:
        if ni in node_parent:
            pw = new_node_w[node_parent[ni]]
            loc = np.linalg.inv(pw) @ new_node_w[ni]
        else:
            loc = new_node_w[ni]
        new_t[ni] = loc[:3, 3].copy()
        new_r[ni] = mat3_to_quat(loc[:3, :3])
        if ni in node_to_slot:
            new_nodes[ni]["translation"] = [float(x) for x in new_t[ni]]
            new_nodes[ni]["rotation"] = [float(x) for x in new_r[ni]]
            new_nodes[ni].pop("scale", None)
            new_nodes[ni].pop("matrix", None)

    # Exact inverseBindMatrices (column-major float32 for glTF)
    new_ibms_row = np.array([np.linalg.inv(new_worlds[s]) for s in range(93)], dtype=np.float64)
    new_ibms_col_f32 = np.ascontiguousarray(new_ibms_row.transpose(0, 2, 1), dtype=np.float32)

    # 3. Retarget Idle, Walk, Brace onto CANON_206!
    #    - Non-finger joints keep W_new_rot(t) = W_old_rot(t) (so skin delta ΔW_old(t) * R_align^-1 produces exact natural pose!)
    #    - All 38 finger joints (31..49 and 58..76) stay strictly at 0-deg straight bind relative to hand_l/r!
    finger_slots_l = set(range(31, 50))
    finger_slots_r = set(range(58, 77))
    finger_nodes_l = {jnodes[s] for s in finger_slots_l}
    finger_nodes_r = {jnodes[s] for s in finger_slots_r}
    hand_node_l = jnodes[slot["hand_l"]]
    hand_node_r = jnodes[slot["hand_r"]]
    pelvis_node = jnodes[slot["pelvis"]]
    root_node = jnodes[slot["root"]]
    root_new_r = new_node_w[root_node][:3, :3]
    orig_pelvis_rest = orig_node_w[pelvis_node][:3, 3]
    new_pelvis_rest = new_node_w[pelvis_node][:3, 3]

    old_leg_len = float(np.linalg.norm(p_old[slot["calf_l"]] - p_old[slot["thigh_l"]]) + np.linalg.norm(p_old[slot["foot_l"]] - p_old[slot["calf_l"]]))
    new_leg_len = float(np.linalg.norm(p_new[slot["calf_l"]] - p_new[slot["thigh_l"]]) + np.linalg.norm(p_new[slot["foot_l"]] - p_new[slot["calf_l"]]))
    leg_ratio = new_leg_len / max(old_leg_len, 1e-6)

    sole_candidates = np.argsort(pos_new[:, 1])[:256]

    def sample_orig_clip(anim: dict[str, Any], t_sec: float) -> list[np.ndarray]:
        pt = [x.copy() for x in orig_t]
        pr = [x.copy() for x in orig_r]
        for ch in anim["channels"]:
            ni = ch["target"]["node"]
            path = ch["target"]["path"]
            samp = anim["samplers"][ch["sampler"]]
            times = glb_accessor(g, bdata, samp["input"]).ravel().astype(np.float64)
            vals = glb_accessor(g, bdata, samp["output"]).astype(np.float64)
            lo = max(0, min(int(np.searchsorted(times, t_sec, side="right")) - 1, len(times) - 1))
            hi = min(lo + 1, len(times) - 1)
            f = 0.0 if lo == hi or samp.get("interpolation") == "STEP" else float(np.clip((t_sec - times[lo]) / max(times[hi] - times[lo], 1e-9), 0.0, 1.0))
            if path == "rotation":
                pr[ni] = quat_slerp(vals[lo], vals[hi], f)
            elif path == "translation":
                pt[ni] = vals[lo] * (1.0 - f) + vals[hi] * f
        w_mats = [np.eye(4, dtype=np.float64) for _ in range(n_nodes)]
        for ni in order:
            lm = np.eye(4, dtype=np.float64)
            lm[:3, :3] = quat_to_mat3(pr[ni])
            lm[:3, 3] = pt[ni]
            w_mats[ni] = (w_mats[node_parent[ni]] @ lm) if ni in node_parent else lm
        return w_mats

    retargeted_clips = []
    for anim in g.get("animations", []):
        name = anim["name"]
        dur = max(float(glb_accessor(g, bdata, s["input"]).max()) for s in anim["samplers"])
        steps = max(2, int(round(dur * 30)))
        times = np.linspace(0.0, dur, steps + 1, dtype=np.float32)

        tracks_r: list[list[np.ndarray]] = [[] for _ in range(n_nodes)]
        tracks_t: list[list[np.ndarray]] = [[] for _ in range(n_nodes)]
        frame_worlds = []
        frame_min_ys = []

        for fi in range(steps + 1):
            t_eval = 0.0 if fi == steps else float(times[fi])
            src_w = sample_orig_clip(anim, t_eval)
            tgt_r = [np.eye(3, dtype=np.float64) for _ in range(n_nodes)]
            tgt_p = [np.zeros(3, dtype=np.float64) for _ in range(n_nodes)]

            for ni in order:
                if ni in finger_nodes_l:
                    # Clean 0-deg straight bind finger riding hand_l rigidly!
                    skin_hand = tgt_r[hand_node_l] @ new_node_w[hand_node_l][:3, :3].T
                    tgt_r[ni] = skin_hand @ new_node_w[ni][:3, :3]
                elif ni in finger_nodes_r:
                    skin_hand = tgt_r[hand_node_r] @ new_node_w[hand_node_r][:3, :3].T
                    tgt_r[ni] = skin_hand @ new_node_w[ni][:3, :3]
                else:
                    tgt_r[ni] = src_w[ni][:3, :3]

                if ni == pelvis_node:
                    dp = (src_w[pelvis_node][:3, 3] - orig_pelvis_rest) * leg_ratio
                    tgt_p[ni] = new_pelvis_rest + dp
                elif ni in node_parent:
                    pi = node_parent[ni]
                    tgt_p[ni] = tgt_p[pi] + tgt_r[pi] @ new_t[ni]
                else:
                    tgt_p[ni] = new_t[ni].copy()

            # Measure sole height on sole_candidates for exact grounding
            pal = np.zeros((93, 4, 4), dtype=np.float64)
            for s, jn in enumerate(jnodes):
                wm = np.eye(4, dtype=np.float64)
                wm[:3, :3] = tgt_r[jn]
                wm[:3, 3] = tgt_p[jn]
                pal[s] = wm @ new_ibms_row[s]
            ys = np.zeros(len(sole_candidates), dtype=np.float64)
            pts_sc = pos_new[sole_candidates]
            for k in range(4):
                sl = jnt_new[sole_candidates, k]
                ws = wgt_new[sole_candidates, k]
                ms = pal[sl]
                ys += ws * (ms[:, 1, 0] * pts_sc[:, 0] + ms[:, 1, 1] * pts_sc[:, 1] + ms[:, 1, 2] * pts_sc[:, 2] + ms[:, 1, 3])
            frame_min_ys.append(float(ys.min()))
            frame_worlds.append((tgt_r, tgt_p))

        clip_min_y = min(frame_min_ys)
        pelvis_lift_y = 0.002 - clip_min_y if (clip_min_y < -0.006 or clip_min_y > 0.015) else 0.0

        for fi in range(steps + 1):
            tgt_r, tgt_p = frame_worlds[fi]
            for ni in order:
                if ni in node_parent:
                    loc_r = tgt_r[node_parent[ni]].T @ tgt_r[ni]
                else:
                    loc_r = tgt_r[ni]
                q = mat3_to_quat(loc_r)
                if tracks_r[ni] and float(np.dot(tracks_r[ni][-1], q)) < 0.0:
                    q = -q
                tracks_r[ni].append(q)
                if ni == pelvis_node:
                    pw = tgt_p[pelvis_node] + np.array([0.0, pelvis_lift_y, 0.0])
                    loc_t = root_new_r.T @ (pw - new_node_w[root_node][:3, 3])
                    tracks_t[ni].append(loc_t)
                else:
                    tracks_t[ni].append(new_t[ni])
        retargeted_clips.append((name, times, tracks_r, tracks_t))

    # 4. Serialize clean GLB 2.0
    views: list[dict[str, Any]] = []
    accessors: list[dict[str, Any]] = []
    chunks: list[bytes] = []
    offset = 0

    def add_acc(arr: np.ndarray, gltf_type: str, comp_type: int, with_minmax: bool = False) -> int:
        nonlocal offset
        arr_c = np.ascontiguousarray(arr)
        raw = arr_c.tobytes()
        views.append({"buffer": 0, "byteOffset": offset, "byteLength": len(raw)})
        chunks.append(raw)
        offset += len(raw)
        pad = (4 - (offset % 4)) % 4
        if pad:
            chunks.append(b"\x00" * pad)
            offset += pad
        w = GLTF_WIDTH[gltf_type]
        count = arr_c.size // w
        acc: dict[str, Any] = {
            "bufferView": len(views) - 1,
            "componentType": comp_type,
            "count": int(count),
            "type": gltf_type,
        }
        if with_minmax:
            flat = arr_c.reshape(count, w)
            acc["min"] = [float(x) for x in flat.min(axis=0)]
            acc["max"] = [float(x) for x in flat.max(axis=0)]
        accessors.append(acc)
        return len(accessors) - 1

    p_f32 = pos_new.astype(np.float32)
    n_f32 = norm_new.astype(np.float32)
    j_u16 = jnt_new.astype(np.uint16)
    w_f32 = wgt_new.astype(np.float32)

    new_attrs = {
        "POSITION": add_acc(p_f32, "VEC3", 5126, with_minmax=True),
        "NORMAL": add_acc(n_f32, "VEC3", 5126),
        "COLOR_0": add_acc(col_old, "VEC3", 5126),
        "JOINTS_0": add_acc(j_u16, "VEC4", 5123),
        "WEIGHTS_0": add_acc(w_f32, "VEC4", 5126),
    }
    idx_comp = 5123 if len(p_f32) < 65536 else 5125
    idx_arr = idx_old.astype(np.uint16 if idx_comp == 5123 else np.uint32)
    idx_acc = add_acc(idx_arr, "SCALAR", idx_comp)
    ibm_acc = add_acc(new_ibms_col_f32, "MAT4", 5126)

    new_anims = []
    for name, times, tracks_r, tracks_t in retargeted_clips:
        time_acc = add_acc(times, "SCALAR", 5126, with_minmax=True)
        channels = []
        samplers = []
        for s, ni in enumerate(jnodes):
            r_arr = np.asarray(tracks_r[ni], dtype=np.float32)
            r_acc = add_acc(r_arr, "VEC4", 5126)
            samplers.append({"input": time_acc, "output": r_acc, "interpolation": "LINEAR"})
            channels.append({"sampler": len(samplers) - 1, "target": {"node": ni, "path": "rotation"}})
            if ni == pelvis_node:
                t_arr = np.asarray(tracks_t[ni], dtype=np.float32)
                t_acc = add_acc(t_arr, "VEC3", 5126)
                samplers.append({"input": time_acc, "output": t_acc, "interpolation": "LINEAR"})
                channels.append({"sampler": len(samplers) - 1, "target": {"node": ni, "path": "translation"}})
        new_anims.append({"name": name, "channels": channels, "samplers": samplers})

    out_json = {
        "asset": {
            "version": "2.0",
            "generator": "waterworld/scripts/bind-body-to-skeleton-206.py",
            "copyright": g.get("asset", {}).get("copyright", ""),
        },
        "scene": g.get("scene", 0),
        "scenes": g["scenes"],
        "nodes": new_nodes,
        "meshes": [{"name": "continuum rig mesh", "primitives": [{"attributes": new_attrs, "indices": idx_acc, "material": 0}]}],
        "materials": g["materials"],
        "skins": [{"name": g["skins"][0].get("name", "skeleton_206"), "joints": jnodes, "inverseBindMatrices": ibm_acc}],
        "animations": new_anims,
        "buffers": [{"byteLength": offset}],
        "bufferViews": views,
        "accessors": accessors,
        "extras": {
            **g.get("extras", {}),
            "skeletonBound": "human-skeleton-206",
        },
    }
    jbytes = json.dumps(out_json, separators=(",", ":")).encode("utf-8")
    jpad = (4 - (len(jbytes) % 4)) % 4
    jbytes += b" " * jpad
    bbytes = b"".join(chunks)
    total_len = 12 + 8 + len(jbytes) + 8 + len(bbytes)
    glb_bytes = (
        struct.pack("<III", 0x46546C67, 2, total_len)
        + struct.pack("<II", len(jbytes), 0x4E4F534A)
        + jbytes
        + struct.pack("<II", len(bbytes), 0x004E4942)
        + bbytes
    )
    glb_out.write_bytes(glb_bytes)

    # Verify max deviation of body.glb rest joints vs CANON_206 (excluding FACIAL_*)
    _, check_p, _, _ = glb_joint_world_matrices(out_json, bbytes)
    non_face = [j for j in range(93) if not (10 <= j <= 22)]
    max_dev_mm = float(np.linalg.norm(check_p[non_face] - p_canon[non_face], axis=1).max()) * 1000.0

    # Measure stand-in sole heights matching gltf.js footContacts (influence >= 0.5 on foot/ball)
    sfl_w = np.where((jnt_new == 83) | (jnt_new == 84), wgt_new, 0.0).sum(axis=1)
    sfr_w = np.where((jnt_new == 91) | (jnt_new == 92), wgt_new, 0.0).sum(axis=1)
    stand_sole_l = float(pos_new[sfl_w >= 0.5, 1].min()) if np.any(sfl_w >= 0.5) else float(pos_new[:, 1].min())
    stand_sole_r = float(pos_new[sfr_w >= 0.5, 1].min()) if np.any(sfr_w >= 0.5) else float(pos_new[:, 1].min())

    lip_upper = p_new[slot["FACIAL_C_LipUpper"]]
    return {
        "bytes": len(glb_bytes),
        "sha256": hashlib.sha256(glb_bytes).hexdigest(),
        "max_dev_mm": max_dev_mm,
        "stand_sole_l": stand_sole_l,
        "stand_sole_r": stand_sole_r,
        "lip_y": float(lip_upper[1]),
        "lip_z": float(lip_upper[2]),
    }


# -------------------------------------------------------------------------------------- Rigid Shift Hair Continuum

def conform_hair_continuum(
    hair_dir: pathlib.Path,
    backup_hair_dir: pathlib.Path | None,
    delta_male: np.ndarray,
    delta_female: np.ndarray,
) -> None:
    """Rigidly shifts the 12 hair/beard continuum types in assets/crew/hair-continuum/atlas.bin.gz
    by delta_male (types 0..4, 9..11) and delta_female (types 5..8) via exact low-bound + sphere
    translation — ZERO quantization loss, 0.2 s runtime!"""
    src_gz = (backup_hair_dir / "atlas.bin.gz") if (backup_hair_dir and (backup_hair_dir / "atlas.bin.gz").exists()) else (hair_dir / "atlas.bin.gz")
    src_man = (backup_hair_dir / "manifest.json") if (backup_hair_dir and (backup_hair_dir / "manifest.json").exists()) else (hair_dir / "manifest.json")
    manifest = json.loads(src_man.read_text(encoding="utf-8"))

    raw = gzip.decompress(src_gz.read_bytes())
    words = np.frombuffer(raw, dtype=np.uint32).copy()
    floats = words.view(np.float32)

    type_count = int(words[H_TYPE_COUNT])
    types_at = int(words[H_TYPES_AT])
    clusters_at = int(words[H_CLUSTERS_AT])

    for ti in range(type_count):
        t_spec = manifest["types"][ti]
        d = (delta_female if t_spec.get("sex") == "female" else delta_male).astype(np.float32)
        to = types_at + ti * CONTINUUM_TYPE_WORDS
        floats[to + T_LOW : to + T_LOW + 3] += d
        floats[to + T_SPHERE : to + T_SPHERE + 3] += d
        floats[to + T_SPLAT_CENTRE : to + T_SPLAT_CENTRE + 3] += d

        c_first = int(words[to + T_CLUSTER_FIRST])
        c_count = int(words[to + T_CLUSTER_COUNT])
        c_block = words[clusters_at + c_first * 16 : clusters_at + (c_first + c_count) * 16].reshape(c_count, 16).view(np.float32)
        c_block[:, 0:3] += d[None, :]
        c_block[:, 4:7] += d[None, :]
        c_block[:, 8:11] += d[None, :]

        if "splat" in t_spec and "centre" in t_spec["splat"]:
            t_spec["splat"]["centre"] = [round(float(t_spec["splat"]["centre"][k]) + float(d[k]), 5) for k in range(3)]

    raw_out = words.tobytes()
    gz_out = gzip.compress(raw_out, compresslevel=9)
    (hair_dir / "atlas.bin.gz").write_bytes(gz_out)

    sha_raw = hashlib.sha256(raw_out).hexdigest()
    sha_gz = hashlib.sha256(gz_out).hexdigest()
    manifest["atlas"]["sha256"] = sha_raw
    manifest["atlas"]["bytes"] = len(raw_out)
    manifest["atlas"]["gzip"] = {"file": "atlas.bin.gz", "bytes": len(gz_out), "sha256": sha_gz}
    if "files" in manifest and "atlas.bin" in manifest["files"]:
        manifest["files"]["atlas.bin"] = {
            "bytes": len(raw_out),
            "sha256": sha_raw,
            "gzip": {"file": "atlas.bin.gz", "bytes": len(gz_out), "sha256": sha_gz},
        }
    manifest["skeletonBound"] = "human-skeleton-206"
    (hair_dir / "manifest.json").write_text(json.dumps(manifest, indent=1) + "\n", encoding="utf-8")
    print(f"[hair] shifted 12 hair/beard continuum types rigidly (male Δ={np.round(delta_male,4).tolist()}, female Δ={np.round(delta_female,4).tolist()})")


# -------------------------------------------------------------------------------------- Main Driver

def main() -> None:
    ap = argparse.ArgumentParser(description="Bind all Waterworld crew bodies & garments onto canonical 206-bone skeleton.")
    ap.add_argument("--only", type=str, default=None, help="Comma-separated body IDs to process")
    ap.add_argument("--backup-dir", type=str, default=None, help="Directory to store/read original pre-bound sources (ensures idempotency)")
    ap.add_argument("--skip-garments", action="store_true")
    ap.add_argument("--skip-hair", action="store_true")
    ap.add_argument("--force", action="store_true", help="Allow re-running without backup even if manifest.skeletonBound is set")
    args = ap.parse_args()

    only = set(args.only.split(",")) if args.only else None
    backup_root = pathlib.Path(args.backup_dir) if args.backup_dir else None

    names, parents, slot, canon_male, canon_female = load_canonical_206_skeleton()
    t0_all = time.time()

    saved_M_align: dict[str, np.ndarray] = {}
    saved_p_old: dict[str, np.ndarray] = {}
    saved_delta_head: dict[str, np.ndarray] = {}
    landmarks: dict[str, dict[str, Any]] = {}

    for bid, sex in CREW_BODIES:
        if only and bid not in only:
            continue
        t0 = time.time()
        bdir = ROOT / "assets/crew/continuum" / bid
        src_dir = bdir
        if backup_root is not None:
            bkp_bdir = backup_root / "continuum" / bid
            if not (bkp_bdir / "body.glb").exists():
                bkp_bdir.mkdir(parents=True, exist_ok=True)
                for fn in ("atlas.bin.gz", "body.glb", "manifest.json"):
                    shutil.copy2(bdir / fn, bkp_bdir / fn)
            src_dir = bkp_bdir

        manifest = json.loads((src_dir / "manifest.json").read_text(encoding="utf-8"))
        if manifest.get("skeletonBound") == "human-skeleton-206" and src_dir == bdir and not args.force:
            print(f"[{bid}] already bound to human-skeleton-206 (pass --backup-dir or --force to re-bind); skipping")
            continue

        g_old, b_old = read_glb(src_dir / "body.glb")
        _, p_old, _, _ = glb_joint_world_matrices(g_old, b_old)
        prim = g_old["meshes"][0]["primitives"][0]["attributes"]
        sp_old = glb_accessor(g_old, b_old, prim["POSITION"]).astype(np.float64)
        sj_old = glb_accessor(g_old, b_old, prim["JOINTS_0"]).astype(np.uint8)
        sw_old = glb_accessor(g_old, b_old, prim["WEIGHTS_0"]).astype(np.float64)

        # Measure left & right boot soles on original stand-in mesh
        fl_m = ((sj_old == 83) | (sj_old == 84)).any(axis=1) & (sw_old[:, 0] > 0.4)
        fr_m = ((sj_old == 91) | (sj_old == 92)).any(axis=1) & (sw_old[:, 0] > 0.4)
        sole_old_l = float(sp_old[fl_m, 1].min()) if np.any(fl_m) else float(sp_old[:, 1].min())
        sole_old_r = float(sp_old[fr_m, 1].min()) if np.any(fr_m) else float(sp_old[:, 1].min())

        rays_l = measure_source_hand_rays(sp_old, sj_old, sw_old, p_old, +1.0)
        rays_r = measure_source_hand_rays(sp_old, sj_old, sw_old, p_old, -1.0)
        p_canon = canon_female if sex == "female" else canon_male
        M_align, delta_head = compute_alignment_field(p_old, p_canon, slot, sex, rays_l, rays_r, sole_old_l, sole_old_r)

        saved_M_align[bid] = M_align
        saved_p_old[bid] = p_old
        saved_delta_head[bid] = delta_head

        # Conform full-resolution atlas.bin.gz
        atlas_res = conform_atlas(
            src_dir / "atlas.bin.gz",
            bdir / "atlas.bin.gz",
            manifest,
            M_align,
            p_old,
            rays_l,
            rays_r,
            is_garment=False,
        )

        # Conform body.glb & retarget Idle/Walk/Brace
        body_res = conform_body_glb(
            src_dir / "body.glb",
            bdir / "body.glb",
            M_align,
            p_old,
            p_canon,
            delta_head,
            rays_l,
            rays_r,
            parents,
            slot,
        )

        # Update manifest receipts & Skeleton-First metadata (preserving albedo receipts & source metadata!)
        manifest["skeletonBound"] = "human-skeleton-206"
        manifest["crossFingerBleed"] = int(atlas_res["bleed_after"])
        manifest["maxJointDeviationMm"] = round(float(body_res["max_dev_mm"]), 4)
        manifest["atlas"]["bytes"] = atlas_res["bytes"]
        manifest["atlas"]["sha256"] = atlas_res["sha256"]
        manifest["atlas"]["gzip"] = atlas_res["gzip"]
        manifest["files"]["atlas.bin"] = {
            "bytes": atlas_res["bytes"],
            "sha256": atlas_res["sha256"],
            "gzip": atlas_res["gzip"],
        }
        manifest["rig"]["spheres"] = atlas_res["rig_spheres"]
        manifest["splat"]["centre"] = atlas_res["splat_centre"]
        manifest["splat"]["rx"] = atlas_res["splat_rx"]
        manifest["splat"]["ry"] = atlas_res["splat_ry"]
        manifest["body"]["bytes"] = body_res["bytes"]
        manifest["body"]["sha256"] = body_res["sha256"]
        manifest["body"]["contactDrift"] = {
            "ankleAboveSole_l": round(atlas_res["full_sole_l"] - body_res["stand_sole_l"], 4),
            "ankleAboveSole_r": round(atlas_res["full_sole_r"] - body_res["stand_sole_r"], 4),
            "pelvisAboveSeat": manifest["body"]["contactDrift"].get("pelvisAboveSeat", 0.0),
        }
        (bdir / "manifest.json").write_text(json.dumps(manifest, indent=1) + "\n", encoding="utf-8")

        landmarks[bid] = {
            "sex": sex,
            "crownY": round(atlas_res["crown_y"], 4),
            "midZ": round(atlas_res["skull_mid_z"], 4),
            "lipY": round(body_res["lip_y"], 4),
            "lipZ": round(body_res["lip_z"], 4),
            "deltaHead": [round(float(x), 4) for x in delta_head],
        }
        dt = time.time() - t0
        print(
            f"[{bid:18s}] bound in {dt:4.1f}s | maxJointDev={body_res['max_dev_mm']:.3f}mm "
            f"| bleed={atlas_res['bleed_after']} | soleL={atlas_res['full_sole_l']:.4f} "
            f"| driftL={manifest['body']['contactDrift']['ankleAboveSole_l']:+.4f} "
            f"| crownY={atlas_res['crown_y']:.4f} midZ={atlas_res['skull_mid_z']:+.4f} "
            f"| lip=({body_res['lip_y']:.4f},{body_res['lip_z']:+.4f})"
        )

    # Conform cold-weather garments using their wearer's exact M_align
    if not args.skip_garments:
        for gid, wearer, sex in CREW_GARMENTS:
            if wearer not in saved_M_align:
                continue
            t0 = time.time()
            gdir = ROOT / "assets/crew/wardrobe" / gid
            src_gdir = gdir
            if backup_root is not None:
                bkp_gdir = backup_root / "wardrobe" / gid
                if not (bkp_gdir / "atlas.bin.gz").exists():
                    bkp_gdir.mkdir(parents=True, exist_ok=True)
                    for fn in ("atlas.bin.gz", "manifest.json"):
                        shutil.copy2(gdir / fn, bkp_gdir / fn)
                src_gdir = bkp_gdir

            gman = json.loads((src_gdir / "manifest.json").read_text(encoding="utf-8"))
            gres = conform_atlas(
                src_gdir / "atlas.bin.gz",
                gdir / "atlas.bin.gz",
                gman,
                saved_M_align[wearer],
                saved_p_old[wearer],
                None,
                None,
                is_garment=True,
            )
            gman["skeletonBound"] = "human-skeleton-206"
            gman["atlas"]["bytes"] = gres["bytes"]
            gman["atlas"]["sha256"] = gres["sha256"]
            gman["atlas"]["gzip"] = gres["gzip"]
            gman["files"]["atlas.bin"] = {
                "bytes": gres["bytes"],
                "sha256": gres["sha256"],
                "gzip": gres["gzip"],
            }
            gman["rig"]["spheres"] = gres["rig_spheres"]
            gman["splat"]["centre"] = gres["splat_centre"]
            gman["splat"]["rx"] = gres["splat_rx"]
            gman["splat"]["ry"] = gres["splat_ry"]
            (gdir / "manifest.json").write_text(json.dumps(gman, indent=1) + "\n", encoding="utf-8")
            print(f"[{gid:22s}] conformed via {wearer} in {time.time()-t0:.1f}s")

    # Rigidly shift hair continuum to stay flush on sailor-male & villager-female
    if not args.skip_hair and "sailor-male" in saved_delta_head and "villager-female" in saved_delta_head:
        hdir = ROOT / "assets/crew/hair-continuum"
        bkp_hdir = None
        if backup_root is not None:
            bkp_hdir = backup_root / "hair-continuum"
            if not (bkp_hdir / "atlas.bin.gz").exists():
                bkp_hdir.mkdir(parents=True, exist_ok=True)
                for fn in ("atlas.bin.gz", "manifest.json"):
                    shutil.copy2(hdir / fn, bkp_hdir / fn)
        conform_hair_continuum(hdir, bkp_hdir, saved_delta_head["sailor-male"], saved_delta_head["villager-female"])

    # Print exact HAIR_REF_ANCHORS & HAIR_BODY_ANCHORS report for js/hair-continuum.js
    if "sailor-male" in landmarks and "villager-female" in landmarks:
        ref_m = landmarks["sailor-male"]
        ref_f = landmarks["villager-female"]
        print("\n=== UPDATED HAIR ANCHOR LANDMARKS (copy into js/hair-continuum.js) ===")
        print(f"HAIR_REF_ANCHORS.male   = {{ crownY: {ref_m['crownY']}, midZ: {ref_m['midZ']}, lipY: {ref_m['lipY']}, lipZ: {ref_m['lipZ']} }}")
        print(f"HAIR_REF_ANCHORS.female = {{ crownY: {ref_f['crownY']}, midZ: {ref_f['midZ']}, lipY: {ref_f['lipY']}, lipZ: {ref_f['lipZ']} }}")
        for bid, lm in landmarks.items():
            ref = ref_f if lm["sex"] == "female" else ref_m
            dy_s = round(lm["crownY"] - ref["crownY"], 4)
            dz_s = round(lm["midZ"] - ref["midZ"], 4)
            dy_b = round(lm["lipY"] - ref["lipY"], 4)
            dz_b = round(lm["lipZ"] - ref["lipZ"], 4)
            print(f"  '{bid}': scalp=[0, {dy_s:+.4f}, {dz_s:+.4f}], beard=[0, {dy_b:+.4f}, {dz_b:+.4f}]")

    print(f"\nDone in {time.time() - t0_all:.1f} s")


if __name__ == "__main__":
    main()
