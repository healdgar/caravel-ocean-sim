#!/usr/bin/env python3
# Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
"""Bakes physical, closed-manifold, skinned 16th-century wild game & coastal bird meshes into
`assets/wildlife/game-1550.bin` alongside clean 1024x1024 UV pelts for 2K Nano Banana 3 PBR.

Species order (matching `js/models/wildlife-game-meshes.js`):
  0 = deer    (European red deer stag/doe, height 1.62 m, 13-joint ANIMAL_JOINT quadruped rig)
  1 = rabbit  (European wild rabbit, height 0.34 m, 13-joint ANIMAL_JOINT quadruped rig)
  2 = pigeon  (Rock dove / dovecote pigeon, wingspan 0.66 m, 7-joint articulated bird wing rig)
  3 = gull    (Coastal harbor seagull, wingspan 1.38 m, 7-joint articulated bird wing rig)
  4 = camel   (Arabian dromedary camel, height 2.12 m, 13-joint ANIMAL_JOINT quadruped rig)
  5 = parrot  (Scarlet macaw / tropical parrot, wingspan 0.94 m, 7-joint articulated bird wing rig)
  6 = pelican (Coastal brown pelican, wingspan 2.08 m, 7-joint articulated bird wing rig)

Supports two input paths per species:
  1. Tripo 3D H3.1 Ultra GLBs cached under `.tripo/wildlife-game/<species>/**/*.glb` (shared or local):
     - Aligns quadrupeds via lower-body/hoof PCA (+Z forward, +Y up, hooves Y=0)
     - Aligns spread-wing birds via 3D wing/spine PCA (±X wingspan, +Z beak forward, dorsal +Y up)
     - Welds UV seams, decimates to hero polycount, repairs to strict closed watertight 2-manifold
       (boundary_edges == 0, non_manifold_edges == 0)
     - Re-unwraps cleanly onto 2-3 continuous anatomical UV islands (sagittal pelts for deer/rabbit,
       dorsal/ventral plumage split along wing/tail leading & trailing rims for pigeon/gull)
     - Cycles-EMIT bakes raw 1024x1024 UV pelts for 2K Nano Banana 3 2x2 PBR decomposition
     - Samples linear `BakeCoat` RGB555 vertex colors from the final de-lit NB3 albedo (when present)
       so FAR continuum & horizon splats match near clusters 1:1
  2. Watertight Blender voxel-remeshed procedural fallback volumes if Tripo GLBs are absent.

Run:
  /Applications/Blender.app/Contents/MacOS/Blender -b -P scripts/bake-wildlife-game-meshes.py -- \
      [--from-tripo /Users/alexwall/dev/waterworld/.tripo/wildlife-game] \
      [--export-raw-pelts] [--render-sheet /path/to/wildlife_game_models.png]
"""
import glob
import heapq
import math
import os
import struct
import sys
from collections import deque

import bmesh
import bpy
import numpy as np
from mathutils import Vector

SCRIPTS_DIR = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(SCRIPTS_DIR)
MAIN_ROOT = "/Users/alexwall/dev/waterworld"
DEFAULT_TRIPO_DIR = (
    os.path.join(MAIN_ROOT, ".tripo", "wildlife-game")
    if os.path.isdir(os.path.join(MAIN_ROOT, ".tripo"))
    else os.path.join(ROOT, ".tripo", "wildlife-game")
)
DEFAULT_RAW_PELT_DIR = (
    os.path.join(MAIN_ROOT, ".cache", "nano-banana-3", "wildlife-game", "raw-pelts")
    if os.path.isdir(os.path.join(MAIN_ROOT, ".cache", "nano-banana-3"))
    else os.path.join(ROOT, ".cache", "nano-banana-3", "wildlife-game", "raw-pelts")
)
OUT_BIN = os.path.join(ROOT, "assets", "wildlife", "game-1550.bin")
OUT_TEX_DIR = os.path.join(ROOT, "assets", "wildlife", "game")

GAME_MAGIC = b"WGAM"
GAME_VERSION = 1
POS_SCALE = 0.00025  # 0.25 mm quantization (covers ±8.19 m cleanly)
RIG_QUADRUPED = 0
RIG_BIRD = 1


def parse_cli():
    args = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    opts = {
        "tripo_dir": DEFAULT_TRIPO_DIR,
        "raw_pelt_dir": DEFAULT_RAW_PELT_DIR,
        "export_raw_pelts": False,
        "merge_existing": False,
        "render_sheet": None,
        "species": None,
        "out_bin": OUT_BIN,
    }
    i = 0
    while i < len(args):
        a = args[i]
        if a == "--from-tripo" and i + 1 < len(args):
            opts["tripo_dir"] = args[i + 1]
            i += 2
        elif a == "--raw-pelt-dir" and i + 1 < len(args):
            opts["raw_pelt_dir"] = args[i + 1]
            i += 2
        elif a == "--export-raw-pelts":
            opts["export_raw_pelts"] = True
            i += 1
        elif a == "--merge-existing":
            opts["merge_existing"] = True
            i += 1
        elif a == "--render-sheet" and i + 1 < len(args):
            opts["render_sheet"] = args[i + 1]
            i += 2
        elif a == "--species" and i + 1 < len(args):
            opts["species"] = [s.strip().lower() for s in args[i + 1].split(",") if s.strip()]
            i += 2
        elif a == "--out-bin" and i + 1 < len(args):
            opts["out_bin"] = args[i + 1]
            i += 2
        else:
            i += 1
    return opts


def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def pack_rgb555(r_lin, g_lin, b_lin):
    """Packs linear RGB [0..1] into positive 15-bit gamma-2.0 RGB555 int16 (1..32767)."""
    r5 = int(round(math.sqrt(max(0.0, min(1.0, float(r_lin)))) * 31.0))
    g5 = int(round(math.sqrt(max(0.0, min(1.0, float(g_lin)))) * 31.0))
    b5 = int(round(math.sqrt(max(0.0, min(1.0, float(b_lin)))) * 31.0))
    return max(1, min(32767, (r5 << 10) | (g5 << 5) | b5))


def find_tripo_glb(tripo_dir, species_name):
    sp_dir = os.path.join(tripo_dir, species_name)
    if not os.path.isdir(sp_dir):
        return None
    glbs = sorted(glob.glob(os.path.join(sp_dir, "**", "*.glb"), recursive=True))
    return glbs[-1] if glbs else None


# ------------------------------------------------------------------ geometry cleanup & manifold repair
def make_strict_closed_manifold(bm):
    """Repairs decimation-induced non-manifold edges/vertices, disconnected fragments, and holes
    so every wildlife mesh is a strict watertight 2-manifold (boundary=0, non_manifold=0).
    """
    for _pass in range(10):
        bm.verts.ensure_lookup_table()
        bm.edges.ensure_lookup_table()
        bm.faces.ensure_lookup_table()

        bad_faces = set()
        for e in bm.edges:
            if len(e.link_faces) > 2:
                for f in e.link_faces:
                    bad_faces.add(f)
        for f in bm.faces:
            if f.calc_area() < 1e-11:
                bad_faces.add(f)
        if bad_faces:
            bmesh.ops.delete(bm, geom=list(bad_faces), context="FACES")

        bm.verts.ensure_lookup_table()
        bm.edges.ensure_lookup_table()
        bm.faces.ensure_lookup_table()
        pinch_faces = set()
        for v in bm.verts:
            if len(v.link_faces) == 0:
                continue
            bdy_deg = sum(1 for e in v.link_edges if e.is_boundary)
            if bdy_deg > 2:
                for f in v.link_faces:
                    pinch_faces.add(f)
                continue
            if not v.is_manifold:
                lfaces = list(v.link_faces)
                vis = {lfaces[0]}
                q = deque([lfaces[0]])
                while q:
                    cf = q.popleft()
                    for e in cf.edges:
                        if v in e.verts:
                            for nf in e.link_faces:
                                if nf not in vis and nf in lfaces:
                                    vis.add(nf)
                                    q.append(nf)
                if len(vis) < len(lfaces):
                    for f in lfaces:
                        pinch_faces.add(f)
        if pinch_faces:
            bmesh.ops.delete(bm, geom=list(pinch_faces), context="FACES")

        loose_e = [e for e in bm.edges if len(e.link_faces) == 0]
        if loose_e:
            bmesh.ops.delete(bm, geom=loose_e, context="EDGES")
        loose_v = [v for v in bm.verts if len(v.link_faces) == 0]
        if loose_v:
            bmesh.ops.delete(bm, geom=loose_v, context="VERTS")

        bm.faces.ensure_lookup_table()
        visited = set()
        comps = []
        for f in bm.faces:
            if f.index in visited:
                continue
            comp = []
            q = deque([f])
            visited.add(f.index)
            while q:
                cur = q.popleft()
                comp.append(cur)
                for e in cur.edges:
                    if len(e.link_faces) == 2:
                        for nf in e.link_faces:
                            if nf.index not in visited:
                                visited.add(nf.index)
                                q.append(nf)
            comps.append(comp)
        if len(comps) > 1:
            comps.sort(key=len, reverse=True)
            del_f = [f for c in comps[1:] for f in c]
            bmesh.ops.delete(bm, geom=del_f, context="FACES")
            loose_e = [e for e in bm.edges if len(e.link_faces) == 0]
            if loose_e:
                bmesh.ops.delete(bm, geom=loose_e, context="EDGES")
            loose_v = [v for v in bm.verts if len(v.link_faces) == 0]
            if loose_v:
                bmesh.ops.delete(bm, geom=loose_v, context="VERTS")

        bm.edges.ensure_lookup_table()
        bdy = [e for e in bm.edges if e.is_boundary]
        if bdy:
            bmesh.ops.holes_fill(bm, edges=bdy, sides=256)
            bmesh.ops.triangulate(bm, faces=bm.faces[:])

        bm.edges.ensure_lookup_table()
        rem_bdy = [e for e in bm.edges if e.is_boundary]
        if rem_bdy:
            bdy_set = set(rem_bdy)
            while bdy_set:
                start_e = next(iter(bdy_set))
                loop_verts = [start_e.verts[0], start_e.verts[1]]
                bdy_set.discard(start_e)
                cur_v = start_e.verts[1]
                while True:
                    nxt = None
                    for e in cur_v.link_edges:
                        if e in bdy_set:
                            nxt = e
                            break
                    if nxt is None:
                        break
                    bdy_set.discard(nxt)
                    cur_v = nxt.other_vert(cur_v)
                    if cur_v == loop_verts[0]:
                        break
                    loop_verts.append(cur_v)
                if len(loop_verts) >= 3:
                    center = sum((v.co for v in loop_verts), Vector((0.0, 0.0, 0.0))) / float(len(loop_verts))
                    vc = bm.verts.new(center)
                    for k in range(len(loop_verts)):
                        va = loop_verts[k]
                        vb = loop_verts[(k + 1) % len(loop_verts)]
                        if va != vb and va != vc and vb != vc:
                            try:
                                bm.faces.new([va, vb, vc])
                            except ValueError:
                                pass

        bm.edges.ensure_lookup_table()
        bm.verts.ensure_lookup_table()
        n_bdy = sum(1 for e in bm.edges if e.is_boundary)
        n_nm = sum(1 for e in bm.edges if not e.is_manifold)
        n_nmv = sum(1 for v in bm.verts if not v.is_manifold)
        if n_bdy == 0 and n_nm == 0 and n_nmv == 0:
            break

    bmesh.ops.triangulate(bm, faces=bm.faces[:])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])


# ------------------------------------------------------------------ coordinate alignment
def align_quadruped_waterworld(pts_bl, height, low_frac=0.52, species_name=""):
    """Converts Blender (x, y, z) -> Waterworld (x, z, -y), aligns +Z forward via lower-body/hoof
    PCA (ignoring wide antlers/ears), scales to exact metric height, centers X/Z symmetrically,
    and grounds hooves/paws at Y = 0.
    """
    pts = np.column_stack([pts_bl[:, 0], pts_bl[:, 2], -pts_bl[:, 1]]).astype(np.float64)
    min_y, max_y = float(pts[:, 1].min()), float(pts[:, 1].max())
    span_y = max(0.05, max_y - min_y)

    low_mask = pts[:, 1] < (min_y + low_frac * span_y)
    low_pts = pts[low_mask] if np.sum(low_mask) > 50 else pts
    xz = low_pts[:, [0, 2]] - low_pts[:, [0, 2]].mean(axis=0)
    _, evecs = np.linalg.eigh((xz.T @ xz) / max(1, len(xz)))
    fw = evecs[:, 1]  # principal horizontal body axis

    # Orient +Z toward head/neck end: for dromedary camels the dorsal hump can exceed head height,
    # so compare the mean elevation of the extreme 14% ends (high outstretched head/muzzle vs lower tail/rump).
    proj = pts[:, 0] * fw[0] + pts[:, 2] * fw[1]
    p_min, p_max = float(proj.min()), float(proj.max())
    p_span = max(1e-4, p_max - p_min)
    if species_name == "camel":
        hi_end_y = float(np.median(pts[proj > p_max - 0.14 * p_span, 1]))
        lo_end_y = float(np.median(pts[proj < p_min + 0.14 * p_span, 1]))
        if lo_end_y > hi_end_y:
            fw = -fw
    else:
        mid_proj = 0.5 * (p_min + p_max)
        if float(pts[proj < mid_proj, 1].max()) > float(pts[proj >= mid_proj, 1].max()):
            fw = -fw

    rt = np.array([fw[1], -fw[0]], dtype=np.float64)
    scale = height / span_y
    wx = (pts[:, 0] * rt[0] + pts[:, 2] * rt[1]) * scale
    wy = (pts[:, 1] - min_y) * scale
    wz = (pts[:, 0] * fw[0] + pts[:, 2] * fw[1]) * scale

    hoof_m = wy < 0.065 * height
    med_z = float(np.median(wz[hoof_m])) if np.any(hoof_m) else 0.5 * (float(wz.min()) + float(wz.max()))
    fore_m = hoof_m & (wz >= med_z)
    hind_m = hoof_m & (wz < med_z)
    cz = 0.5 * (
        (float(np.median(wz[fore_m])) if np.any(fore_m) else float(wz.max()))
        + (float(np.median(wz[hind_m])) if np.any(hind_m) else float(wz.min()))
    )
    body_span_z = float(wz.max() - wz.min())
    mid_barrel = (wy > 0.25 * height) & (wy < 0.62 * height) & (np.abs(wz - cz) < 0.26 * body_span_z)
    if np.sum(mid_barrel) >= 8:
        cx = 0.5 * (float(np.percentile(wx[mid_barrel], 2)) + float(np.percentile(wx[mid_barrel], 98)))
    elif np.any(hoof_m):
        cx = 0.5 * (float(np.percentile(wx[hoof_m], 5)) + float(np.percentile(wx[hoof_m], 95)))
    else:
        cx = 0.5 * (float(wx.min()) + float(wx.max()))

    wx -= cx
    wz -= cz
    wy -= float(wy.min())
    return np.column_stack([wx, wy, wz]).astype(np.float32), float(scale)


def align_bird_waterworld(pts_bl, target_wingspan, species_name=""):
    """Aligns an open-wing flying bird strictly into Waterworld coordinates:
      ±X = wingspan (exact `target_wingspan` meters),
      +Z = beak/head forward, -Z = fanned tail aft,
      +Y = dorsal up (level flight plane, centered around torso CG at Y = 0).
    Uses 3D PCA so even slightly banked/pitched Tripo flight poses level out cleanly!
    """
    pts = np.column_stack([pts_bl[:, 0], pts_bl[:, 2], -pts_bl[:, 1]]).astype(np.float64)
    mean_p = pts.mean(axis=0)
    centered = pts - mean_p
    evals, evecs = np.linalg.eigh((centered.T @ centered) / max(1, len(centered)))
    # Eigenvalues ascending: 0 = dorsal/ventral thickness (Y), 1 = beak-to-tail spine (Z), 2 = wingspan (X)
    e_up = evecs[:, 0].copy()
    e_fwd = evecs[:, 1].copy()
    e_right = evecs[:, 2].copy()

    # Keep dorsal +Y aligned with world +Y (upward in original model)
    if e_up[1] < 0.0:
        e_up = -e_up

    # Distinguish head/beak (+Z) from tail (-Z) along torso centerline:
    px = centered @ e_right
    py = centered @ e_up
    pz = centered @ e_fwd
    span_x = max(1e-4, float(px.max() - px.min()))
    torso_m = np.abs(px) < 0.24 * span_x
    t_px = px[torso_m] if np.sum(torso_m) > 40 else px
    t_pz = pz[torso_m] if np.sum(torso_m) > 40 else pz
    z_lo, z_hi = float(t_pz.min()), float(t_pz.max())
    z_span = max(1e-4, z_hi - z_lo)
    if species_name == "parrot":
        # Scarlet macaw has a very long slender trailing tail sticking far aft of the wing shoulder chord,
        # while its compact curved head/beak sits close to the wing leading edge.
        wing_root_m = (np.abs(px) > 0.14 * span_x) & (np.abs(px) < 0.34 * span_x)
        wing_z_med = float(np.median(pz[wing_root_m])) if np.any(wing_root_m) else 0.5 * (z_lo + z_hi)
        if (z_hi - wing_z_med) > (wing_z_med - z_lo):
            e_fwd = -e_fwd
    else:
        # Extreme 14% ends: pointed beak is narrower in |X| than the wide fanned tail feathers!
        pos_end_x = np.abs(t_px[t_pz > z_hi - 0.14 * z_span])
        neg_end_x = np.abs(t_px[t_pz < z_lo + 0.14 * z_span])
        pos_half_w = float(np.percentile(pos_end_x, 95)) if len(pos_end_x) > 4 else 0.0
        neg_half_w = float(np.percentile(neg_end_x, 95)) if len(neg_end_x) > 4 else 0.0
        if pos_half_w > neg_half_w:
            e_fwd = -e_fwd

    # Enforce strict right-handed orthonormal frame: X = cross(Y, Z), Y = cross(Z, X)
    e_right = np.cross(e_up, e_fwd)
    e_right /= max(1e-9, float(np.linalg.norm(e_right)))
    e_up = np.cross(e_fwd, e_right)
    e_up /= max(1e-9, float(np.linalg.norm(e_up)))

    # Refine roll angle so left and right wingtips sit at identical Y (zero bank)
    rx = centered @ e_right
    ry = centered @ e_up
    rz = centered @ e_fwd
    tip_r = ry[rx > np.percentile(rx, 97)]
    tip_l = ry[rx < np.percentile(rx, 3)]
    if len(tip_r) > 4 and len(tip_l) > 4:
        dy_tips = float(np.median(tip_r) - np.median(tip_l))
        dx_tips = float(np.median(rx[rx > np.percentile(rx, 97)]) - np.median(rx[rx < np.percentile(rx, 3)]))
        if abs(dx_tips) > 1e-4:
            roll = math.atan2(dy_tips, dx_tips)
            cr, sr = math.cos(-roll), math.sin(-roll)
            rx, ry = rx * cr - ry * sr, rx * sr + ry * cr

    # Refine pitch angle so torso spine (beak -> tail) flies horizontally (zero nose-dive/climb)
    c_span = max(1e-4, float(rx.max() - rx.min()))
    mid_body = np.abs(rx) < 0.12 * c_span
    if np.sum(mid_body) > 40:
        bz = rz[mid_body]
        by = ry[mid_body]
        front_y = float(np.median(by[bz > np.percentile(bz, 82)]))
        rear_y = float(np.median(by[bz < np.percentile(bz, 18)]))
        dz_body = float(np.percentile(bz, 82) - np.percentile(bz, 18))
        if dz_body > 1e-4:
            pitch = max(-0.45, min(0.45, math.atan2(front_y - rear_y, dz_body)))
            cp, sp = math.cos(pitch), math.sin(pitch)
            rz, ry = rz * cp + ry * sp, -rz * sp + ry * cp

    # Verify dorsal back is +Y (tucked feet/keel bulge extend further downward below wing plane than dorsal back!)
    wing_m = np.abs(rx) > 0.25 * c_span
    wing_y = float(np.median(ry[wing_m])) if np.any(wing_m) else 0.0
    torso_y = ry[mid_body] if np.any(mid_body) else ry
    below_wing = wing_y - float(np.percentile(torso_y, 2))
    above_wing = float(np.percentile(torso_y, 98)) - wing_y
    # Keep dorsal up if it wasn't accidentally inverted; note world +Y check already prefers upright.
    if above_wing > below_wing * 2.2 and e_up[1] < 0.25:
        rx = -rx
        ry = -ry

    raw_span = max(1e-4, float(rx.max() - rx.min()))
    scale = float(target_wingspan) / raw_span
    wx = rx * scale
    wy = ry * scale
    wz = rz * scale

    # Center X symmetrically between wingtips, Z on wing shoulder root, Y on torso CG
    cx = 0.5 * (float(wx.min()) + float(wx.max()))
    wx -= cx
    root_m = (np.abs(wx) > 0.10 * target_wingspan) & (np.abs(wx) < 0.24 * target_wingspan)
    cz = float(np.median(wz[root_m])) if np.any(root_m) else 0.5 * (float(wz.min()) + float(wz.max()))
    wz -= cz
    cy = float(np.median(wy[np.abs(wx) < 0.12 * target_wingspan])) if np.any(np.abs(wx) < 0.12 * target_wingspan) else 0.0
    wy -= cy

    return np.column_stack([wx, wy, wz]).astype(np.float32), float(scale)


# ------------------------------------------------------------------ rig measurement & skinning parts
def measure_quadruped_rig(bm, height, species_name):
    pts = [v.co for v in bm.verts]
    min_z = min(p.z for p in pts)
    max_z = max(p.z for p in pts)
    body_len = max(0.15, max_z - min_z)

    hoof_y = (0.09 if species_name == "rabbit" else 0.06) * height
    fore_hooves = [p.z for p in pts if p.y < hoof_y and p.z >= 0.0]
    hind_hooves = [p.z for p in pts if p.y < hoof_y and p.z < 0.0]
    front_z = float(np.median(fore_hooves)) if fore_hooves else 0.26 * body_len
    back_z = float(np.median(hind_hooves)) if hind_hooves else -0.26 * body_len

    # Measure belly clearance between fore and hind legs
    belly_floor_min = (0.12 if species_name == "rabbit" else 0.24) * height
    barrel_ys = [
        p.y for p in pts
        if abs(p.x) < 0.08 * height and (back_z + 0.18 * (front_z - back_z)) < p.z < (front_z - 0.18 * (front_z - back_z))
        and p.y > belly_floor_min
    ]
    if not barrel_ys:
        barrel_ys = [p.y for p in pts if abs(p.x) < 0.10 * height and abs(p.z) < 0.16 * body_len and p.y > belly_floor_min]
    default_belly = (0.20 if species_name == "rabbit" else 0.42) * height
    belly_min_y = float(np.percentile(barrel_ys, 3)) if barrel_ys else default_belly
    margin = 0.008 if species_name == "rabbit" else 0.015
    leg_top_y = max(0.06 * height, belly_min_y - margin)
    leg_y = belly_min_y + margin
    if species_name in ("deer", "camel"):
        # Red deer & dromedary camel have a tufted tail perched behind the hind legs
        tail_z = min_z + (0.085 if species_name == "camel" else 0.065) * body_len
    else:
        tail_z = max(min_z + 0.14 * body_len, back_z - 0.16 * height)

    neck_z = front_z + (0.04 if species_name == "rabbit" else 0.03) * height
    neck_slice = [p.y for p in pts if abs(p.z - neck_z) < 0.06 * height and p.y > belly_min_y]
    if neck_slice:
        n_lo, n_hi = float(np.percentile(neck_slice, 10)), float(np.percentile(neck_slice, 90))
        neck_piv_y = n_lo + 0.50 * (n_hi - n_lo)
        base_y_neck = max(belly_min_y + margin, n_lo + 0.16 * (n_hi - n_lo))
    else:
        neck_piv_y = (0.48 if species_name == "rabbit" else 0.58) * height
        base_y_neck = (0.34 if species_name == "rabbit" else 0.48) * height
    neck_max_span = max(0.08, max_z - neck_z)

    return {
        "neckPivot": (0.0, round(neck_piv_y, 4), round(neck_z, 4)),
        "legY": round(leg_y, 4),
        "frontZ": round(front_z, 4),
        "backZ": round(back_z, 4),
        "belly_min_y": belly_min_y,
        "leg_top_y": leg_top_y,
        "tail_z": tail_z,
        "neck_z": neck_z,
        "neck_max_span": neck_max_span,
        "base_y_neck": base_y_neck,
        "height": round(height, 4),
        "wingSpan": 0.0,
        "wingRootX": 0.0,
        "wingWristX": 0.0,
        "tailY": 0.0,
        "bodyLength": round(body_len, 4),
        "rigKind": RIG_QUADRUPED,
    }


def classify_quadruped_part(p, rig, species_name):
    height = rig["height"]
    tail_z = rig["tail_z"]
    leg_top_y = rig["leg_top_y"]
    front_z = rig["frontZ"]
    back_z = rig["backZ"]
    neck_z = rig["neck_z"]
    neck_max_span = rig["neck_max_span"]
    base_y_neck = rig["base_y_neck"]

    # 1. Tail (deer short tufted rump tail sits high above leg_top_y; rabbit cotton scut sits behind hind legs)
    tail_min_y = (leg_top_y + 0.16 * height) if species_name == "deer" else (0.08 * height)
    if p.z < tail_z and p.y > tail_min_y:
        return 6.0
    # 2. Four legs below belly_min_y
    if p.y < leg_top_y and p.z >= tail_z:
        is_front = p.z >= 0.5 * (front_z + back_z)
        is_right = p.x >= 0.0
        if is_front:
            return 3.0 if is_right else 2.0
        return 5.0 if is_right else 4.0
    # 3. Rigid antlers/ears/head & smoothly blended neck
    # For deer, keep entire antler rack above crown height (y > 0.72*height) strictly at 1.98 (rigid with head)
    if species_name == "deer" and p.y > 0.72 * height and p.z > neck_z - 0.12 * height:
        return 1.98
    if species_name == "rabbit" and p.y > 0.62 * height and p.z > neck_z - 0.08 * height:
        return 1.98
    if p.z > neck_z and p.y > base_y_neck:
        neck_span = max(0.05, min(neck_max_span * 0.42, 0.22 * height))
        z_frac = max(0.0, min(1.0, (p.z - neck_z) / neck_span))
        y_fade = max(0.0, min(1.0, (p.y - base_y_neck) / max(0.03, 0.08 * height)))
        y_fade = y_fade * y_fade * (3.0 - 2.0 * y_fade)
        w = max(0.02, min(0.98, z_frac * y_fade))
        return 1.0 + w
    return 0.0


def measure_bird_rig(bm, target_wingspan, species_name):
    """Measures exact 7-joint articulated flight rig pivots directly from the aligned bird BMesh."""
    pts = np.array([[v.co.x, v.co.y, v.co.z] for v in bm.verts], dtype=np.float64)
    min_x, max_x = float(pts[:, 0].min()), float(pts[:, 0].max())
    min_y, max_y = float(pts[:, 1].min()), float(pts[:, 1].max())
    min_z, max_z = float(pts[:, 2].min()), float(pts[:, 2].max())
    wing_span = max(0.1, max_x - min_x)
    height = max(0.04, max_y - min_y)
    body_len = max(0.1, max_z - min_z)

    # Shoulder (wing root) and carpal (wrist) X coordinates as fractions of half-wingspan
    half_span = 0.5 * wing_span
    root_frac = 0.15 if species_name == "pigeon" else 0.12
    wrist_frac = 0.46 if species_name == "pigeon" else 0.48
    wing_root_x = half_span * root_frac
    wing_wrist_x = half_span * wrist_frac

    root_band = (np.abs(pts[:, 0]) >= wing_root_x * 0.85) & (np.abs(pts[:, 0]) <= wing_root_x * 1.45)
    wing_y = float(np.median(pts[root_band, 1])) if np.any(root_band) else 0.0
    wing_z = float(np.median(pts[root_band, 2])) if np.any(root_band) else 0.0

    # Neck/head pivot forward of shoulders along centerline
    torso_m = np.abs(pts[:, 0]) < wing_root_x * 1.05
    t_pts = pts[torso_m] if np.any(torso_m) else pts
    t_min_z, t_max_z = float(t_pts[:, 2].min()), float(t_pts[:, 2].max())
    neck_z = wing_z + 0.42 * max(0.04, t_max_z - wing_z)
    neck_slice = t_pts[np.abs(t_pts[:, 2] - neck_z) < 0.08 * body_len]
    neck_y = float(np.median(neck_slice[:, 1])) if len(neck_slice) > 4 else wing_y

    # Tail dock pivot aft of body rump
    tail_z = t_min_z + 0.34 * max(0.05, wing_z - t_min_z)
    tail_slice = t_pts[np.abs(t_pts[:, 2] - tail_z) < 0.08 * body_len]
    tail_y = float(np.median(tail_slice[:, 1])) if len(tail_slice) > 4 else wing_y

    return {
        "neckPivot": (0.0, round(neck_y, 4), round(neck_z, 4)),
        "legY": round(wing_y, 4),       # wingY stored in legY slot
        "frontZ": round(wing_z, 4),     # wingZ stored in frontZ slot
        "backZ": round(tail_z, 4),      # tailZ stored in backZ slot
        "height": round(height, 4),
        "wingSpan": round(wing_span, 4),
        "wingRootX": round(wing_root_x, 4),
        "wingWristX": round(wing_wrist_x, 4),
        "tailY": round(tail_y, 4),
        "bodyLength": round(body_len, 4),
        "neck_z": neck_z,
        "tail_z": tail_z,
        "t_max_z": t_max_z,
        "t_min_z": t_min_z,
        "rigKind": RIG_BIRD,
    }


def classify_bird_part(p, rig):
    """Smooth 7-joint bird wing/head/tail part encoding matching `js/models/wildlife-game-meshes.js`:
      0.0        : body / torso / tucked feet
      1.02..1.98 : body -> head
      2.02..2.98 : body -> leftWingInner  (x < 0)
      3.02..3.98 : leftWingInner -> leftWingOuter
      4.02..4.98 : body -> rightWingInner (x > 0)
      5.02..5.98 : rightWingInner -> rightWingOuter
      6.02..6.98 : body -> tail
    """
    ax = abs(p.x)
    root_x = rig["wingRootX"]
    wrist_x = rig["wingWristX"]
    wing_z = rig["frontZ"]
    tail_z = rig["tail_z"]
    neck_z = rig["neck_z"]

    # Wings: smooth shoulder transition [0.78*root_x .. 1.28*root_x], wrist transition [0.88*wrist_x .. 1.15*wrist_x]
    # Keep wide fanned tail feathers strictly in tail (not wings!)
    if ax > root_x * 0.78 and p.z > tail_z + 0.02 * rig["bodyLength"]:
        is_right = p.x > 0.0
        if ax < wrist_x * 0.88:
            t = max(0.0, min(1.0, (ax - root_x * 0.78) / max(1e-4, root_x * 0.55)))
            w = max(0.02, min(0.98, t))
            return (4.0 if is_right else 2.0) + w
        t = max(0.0, min(1.0, (ax - wrist_x * 0.88) / max(1e-4, wrist_x * 0.28)))
        w = max(0.02, min(0.98, t))
        return (5.0 if is_right else 3.0) + w

    # Head & neck
    if p.z > neck_z:
        span = max(0.025, 0.35 * (rig["t_max_z"] - neck_z))
        w = max(0.02, min(0.98, (p.z - neck_z) / span))
        return 1.0 + w

    # Fanned tail
    if p.z < tail_z:
        span = max(0.025, 0.30 * (tail_z - rig["t_min_z"]))
        w = max(0.02, min(0.98, (tail_z - p.z) / span))
        return 6.0 + w

    return 0.0


# ------------------------------------------------------------------ clean anatomical UV seams
def compute_sagittal_midline_x(pts, height):
    z_min, z_max = float(pts[:, 2].min()), float(pts[:, 2].max())
    n_bins = 48
    zs = np.linspace(z_min, z_max, n_bins)
    dz = (z_max - z_min) / n_bins
    xs = np.zeros(n_bins, dtype=np.float64)
    valid = np.zeros(n_bins, dtype=bool)
    for i, zc in enumerate(zs):
        m = (np.abs(pts[:, 2] - zc) <= dz * 1.2) & (pts[:, 1] < 0.75 * height)
        if np.sum(m) < 8:
            m = np.abs(pts[:, 2] - zc) <= dz * 2.0
        if np.sum(m) >= 4:
            sub_x = pts[m, 0]
            xs[i] = 0.5 * (float(np.percentile(sub_x, 15)) + float(np.percentile(sub_x, 85)))
            valid[i] = True
    if np.any(valid):
        idx_v = np.where(valid)[0]
        xs = np.interp(np.arange(n_bins), idx_v, xs[idx_v])
        for _ in range(4):
            xs_pad = np.pad(xs, 1, mode="edge")
            xs = 0.25 * xs_pad[:-2] + 0.5 * xs_pad[1:-1] + 0.25 * xs_pad[2:]
    return zs, xs


def dijkstra_seam_path(bm, start_vert, goal_set, cost_fn):
    dist = {start_vert.index: 0.0}
    prev_edge = {}
    pq = [(0.0, start_vert.index)]
    visited = set()
    while pq:
        d, u_idx = heapq.heappop(pq)
        if u_idx in visited:
            continue
        visited.add(u_idx)
        if u_idx in goal_set:
            edges = []
            cur = u_idx
            while cur in prev_edge:
                e, parent_idx = prev_edge[cur]
                edges.append(e)
                cur = parent_idx
            return edges
        u = bm.verts[u_idx]
        for e in u.link_edges:
            v = e.other_vert(u)
            v_idx = v.index
            if v_idx in visited:
                continue
            nd = d + cost_fn(u, v, e)
            if nd < dist.get(v_idx, 1e30):
                dist[v_idx] = nd
                prev_edge[v_idx] = (e, u_idx)
                heapq.heappush(pq, (nd, v_idx))
    return []


def smooth_face_regions(bm, region):
    """Majority-smooths noisy face region boundaries and merges tiny isolated islands."""
    for _ in range(4):
        new_reg = dict(region)
        for f in bm.faces:
            nbrs = [lf for e in f.edges for lf in e.link_faces if lf != f]
            if len(nbrs) >= 2:
                counts = {}
                for nf in nbrs:
                    r = region[nf.index]
                    counts[r] = counts.get(r, 0) + 1
                best_r, best_c = max(counts.items(), key=lambda kv: kv[1])
                if best_c == len(nbrs) and best_r != region[f.index]:
                    new_reg[f.index] = best_r
        region = new_reg

    for _ in range(6):
        visited = set()
        comps_by_reg = {}
        for f in bm.faces:
            if f.index in visited:
                continue
            r = region[f.index]
            comp = []
            q = deque([f])
            visited.add(f.index)
            while q:
                cur = q.popleft()
                comp.append(cur)
                for e in cur.edges:
                    for nf in e.link_faces:
                        if nf.index not in visited and region[nf.index] == r:
                            visited.add(nf.index)
                            q.append(nf)
            comps_by_reg.setdefault(r, []).append(comp)

        changed = 0
        for r, comps in comps_by_reg.items():
            if len(comps) <= 1:
                continue
            comps.sort(key=len, reverse=True)
            for small in comps[1:]:
                nbr_counts = {}
                small_set = {f.index for f in small}
                for f in small:
                    for e in f.edges:
                        for nf in e.link_faces:
                            if nf.index not in small_set:
                                nr = region[nf.index]
                                nbr_counts[nr] = nbr_counts.get(nr, 0) + 1
                target_r = max(nbr_counts.items(), key=lambda kv: kv[1])[0] if nbr_counts else (1 - r)
                for f in small:
                    region[f.index] = target_r
                    changed += 1
        if changed == 0:
            break
    return region


def mark_quadruped_pelt_seams(obj, height, species_name):
    """Clean anatomical left/right pelt UV seams + hidden medial inner-leg relief slits +
    antler/ear underside relief slits so zero seams cross faces, eyes, or flanks.
    """
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bm.verts.ensure_lookup_table()
    bm.edges.ensure_lookup_table()
    bm.faces.ensure_lookup_table()
    for e in bm.edges:
        e.seam = False

    pts = np.array([[v.co.x, v.co.y, v.co.z] for v in bm.verts], dtype=np.float64)
    zs, xs_mid = compute_sagittal_midline_x(pts, height)

    def x_mid_at(z):
        return float(np.interp(z, zs, xs_mid))

    region = {}
    for f in bm.faces:
        c = f.calc_center_median()
        xm = x_mid_at(c.z)
        is_right = (c.x - xm) >= 0.0
        if species_name == "deer" and c.y > 0.78 * height:
            region[f.index] = 3 if is_right else 2  # detach branching antler racks at pedicles for zero face stretch
        elif species_name == "rabbit" and c.y > 0.64 * height:
            region[f.index] = 3 if is_right else 2  # detach tall upright ears at base for crisp eye/face texel density
        else:
            region[f.index] = 1 if is_right else 0
    region = smooth_face_regions(bm, region)

    seam_verts = set()
    boundary_edges = 0
    for e in bm.edges:
        if len(e.link_faces) == 2 and region[e.link_faces[0].index] != region[e.link_faces[1].index]:
            e.seam = True
            boundary_edges += 1
            seam_verts.add(e.verts[0].index)
            seam_verts.add(e.verts[1].index)

    # Hidden inner-leg relief slits from each hoof/paw to sagittal midline
    hoof_verts = [v for v in bm.verts if v.co.y < 0.10 * height]
    med_z = float(np.median([v.co.z for v in hoof_verts])) if hoof_verts else 0.0
    leg_edges = 0
    for is_front in (True, False):
        for is_right in (True, False):
            reg_id = 1 if is_right else 0
            cands = [
                v for v in bm.verts
                if v.co.y < 0.28 * height
                and ((v.co.z >= med_z) == is_front)
                and any(region[f.index] == reg_id for f in v.link_faces)
            ]
            if not cands:
                continue
            v_hoof = min(cands, key=lambda v: v.co.y + 0.05 * abs(v.co.x - x_mid_at(v.co.z)))

            def leg_cost(u, v, e, r_id=reg_id):
                p = 0.5 * (u.co + v.co)
                dx_mid = abs(p.x - x_mid_at(p.z))
                elen = (u.co - v.co).length
                pen = 1.0 + 18.0 * dx_mid / max(0.08, height)
                if p.y > 0.55 * height:
                    pen += 40.0 * (p.y - 0.55 * height) / height
                if not any(region[f.index] == r_id for f in v.link_faces):
                    pen += 100.0
                return elen * pen

            for e in dijkstra_seam_path(bm, v_hoof, seam_verts, leg_cost):
                e.seam = True
                leg_edges += 1

    # Deer branching antlers / rabbit tall ears: add underside relief seams from extremities to seam_verts
    extra_edges = 0
    if species_name == "deer":
        # Detach left & right antler beams near pedicles + add back-side slits along major tines
        for is_right in (True, False):
            reg_id = 1 if is_right else 0
            s_sign = 1.0 if is_right else -1.0
            tips = [
                v for v in bm.verts
                if v.co.y > 0.78 * height and (v.co.x - x_mid_at(v.co.z)) * s_sign > 0.05 * height
            ]
            if not tips:
                continue
            # Pick highest outer tine tip and innermost brow tine tip
            v_hi = max(tips, key=lambda v: v.co.y + 0.5 * abs(v.co.x))

            def antler_cost(u, v, e, r_id=reg_id):
                n = (u.normal + v.normal).normalized() if (u.normal + v.normal).length > 1e-6 else Vector((0, 1, 0))
                elen = (u.co - v.co).length
                pen = 1.0 + 3.5 * max(0.0, n.y) + 3.5 * max(0.0, n.z)
                if not any(region[f.index] == r_id for f in v.link_faces):
                    pen += 100.0
                return elen * pen

            for e in dijkstra_seam_path(bm, v_hi, seam_verts, antler_cost):
                e.seam = True
                extra_edges += 1
    elif species_name == "rabbit":
        for is_right in (True, False):
            reg_id = 1 if is_right else 0
            s_sign = 1.0 if is_right else -1.0
            tips = [
                v for v in bm.verts
                if v.co.y > 0.72 * height and (v.co.x - x_mid_at(v.co.z)) * s_sign > 0.02 * height
            ]
            if not tips:
                continue
            v_ear = max(tips, key=lambda v: v.co.y)

            def ear_cost(u, v, e, r_id=reg_id):
                n = (u.normal + v.normal).normalized() if (u.normal + v.normal).length > 1e-6 else Vector((0, 1, 0))
                elen = (u.co - v.co).length
                pen = 1.0 + 5.0 * max(0.0, n.z)  # keep seam on back of ear
                if not any(region[f.index] == r_id for f in v.link_faces):
                    pen += 100.0
                return elen * pen

            for e in dijkstra_seam_path(bm, v_ear, seam_verts, ear_cost):
                e.seam = True
                extra_edges += 1

    bm.to_mesh(obj.data)
    bm.free()
    obj.data.update()
    print(f"[pelt-uv] {species_name}: sagittal={boundary_edges}, legs={leg_edges}, extra={extra_edges}")


def mark_bird_plumage_seams(obj, species_name, wing_span):
    """Clean 6-island anatomical plumage UV layout with near-zero UV stretch:
      0 / 1: Left & Right torso + head + beak + fanned tail (crisp profile eyes, iridescent neck, breast)
      2 / 3: Left Wing Dorsal (top) & Ventral (bottom) flat planar airfoil sheets
      4 / 5: Right Wing Dorsal (top) & Ventral (bottom) flat planar airfoil sheets
    """
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bm.verts.ensure_lookup_table()
    bm.edges.ensure_lookup_table()
    bm.faces.ensure_lookup_table()
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    bm.normal_update()
    for e in bm.edges:
        e.seam = False

    half_span = 0.5 * max(0.1, float(wing_span))
    root_x = half_span * (0.16 if species_name == "pigeon" else 0.13)
    pts = np.array([[v.co.x, v.co.y, v.co.z] for v in bm.verts], dtype=np.float64)
    min_z, max_z = float(pts[:, 2].min()), float(pts[:, 2].max())
    tail_cut_z = min_z + 0.30 * (max_z - min_z)

    region = {}
    for f in bm.faces:
        c = f.calc_center_median()
        if abs(c.x) > root_x and c.z > tail_cut_z:
            dorsal = f.normal.y >= 0.0
            if c.x < 0.0:
                region[f.index] = 2 if dorsal else 3
            else:
                region[f.index] = 4 if dorsal else 5
        else:
            region[f.index] = 1 if c.x >= 0.0 else 0
    region = smooth_face_regions(bm, region)

    boundary_edges = 0
    for e in bm.edges:
        if len(e.link_faces) == 2 and region[e.link_faces[0].index] != region[e.link_faces[1].index]:
            e.seam = True
            boundary_edges += 1

    bm.to_mesh(obj.data)
    bm.free()
    obj.data.update()
    print(f"[plumage-uv] {species_name}: 6-island plumage seam_edges={boundary_edges}")


# ------------------------------------------------------------------ Cycles texture baking & resampling
def flood_fill_unbaked_pixels(rgba_f32):
    """Dilates valid baked colors into untouched margin/background texels so GPU mipmaps never bleed black."""
    h, w, _ = rgba_f32.shape
    valid = (rgba_f32[:, :, 3] > 0.5) & (np.max(rgba_f32[:, :, :3], axis=2) >= 0.004)
    if np.all(valid) or not np.any(valid):
        return rgba_f32[:, :, :3]
    out = rgba_f32[:, :, :3].copy()
    cur_valid = valid.copy()
    for _ in range(72):
        if np.all(cur_valid):
            break
        acc = np.zeros_like(out)
        cnt = np.zeros((h, w), dtype=np.float32)
        for dy in (-1, 0, 1):
            for dx in (-1, 0, 1):
                if dy == 0 and dx == 0:
                    continue
                ys = slice(max(0, dy), h + min(0, dy))
                xs = slice(max(0, dx), w + min(0, dx))
                yd = slice(max(0, -dy), h + min(0, -dy))
                xd = slice(max(0, -dx), w + min(0, -dx))
                m = cur_valid[ys, xs]
                acc[yd, xd] += out[ys, xs] * m[:, :, None]
                cnt[yd, xd] += m.astype(np.float32)
        fill = (~cur_valid) & (cnt > 0.0)
        if not np.any(fill):
            break
        out[fill] = acc[fill] / cnt[fill, None]
        cur_valid[fill] = True
    if not np.all(cur_valid):
        out[~cur_valid] = out[valid].mean(axis=0)
    return out


def bake_clean_pelt_texture(src_obj, tgt_obj, src_img, species_name, out_png_path, tex_size=1024, cage_extrusion=0.025):
    """Bakes lighting-free Cycles EMIT color from high-res Tripo source_obj onto clean UV target_obj."""
    mat_src = bpy.data.materials.new(name=f"{species_name}_emit_src")
    mat_src.use_nodes = True
    nt = mat_src.node_tree
    nt.nodes.clear()
    n_out = nt.nodes.new("ShaderNodeOutputMaterial")
    n_emit = nt.nodes.new("ShaderNodeEmission")
    n_tex = nt.nodes.new("ShaderNodeTexImage")
    n_tex.image = src_img
    n_tex.interpolation = "Linear"
    nt.links.new(n_tex.outputs["Color"], n_emit.inputs["Color"])
    nt.links.new(n_emit.outputs["Emission"], n_out.inputs["Surface"])
    src_obj.data.materials.clear()
    src_obj.data.materials.append(mat_src)

    bake_img = bpy.data.images.new(name=f"{species_name}_pelt_baked", width=tex_size, height=tex_size, alpha=True, float_buffer=False)
    bake_img.colorspace_settings.name = "sRGB"
    bake_img.pixels.foreach_set(np.zeros(tex_size * tex_size * 4, dtype=np.float32))
    mat_tgt = bpy.data.materials.new(name=f"{species_name}_bake_tgt")
    mat_tgt.use_nodes = True
    nt_t = mat_tgt.node_tree
    nt_t.nodes.clear()
    nt_t.nodes.new("ShaderNodeOutputMaterial")
    nt_tex = nt_t.nodes.new("ShaderNodeTexImage")
    nt_tex.image = bake_img
    nt_t.nodes.active = nt_tex
    tgt_obj.data.materials.clear()
    tgt_obj.data.materials.append(mat_tgt)

    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = 4
    scene.cycles.use_denoising = False
    scene.cycles.bake_type = "EMIT"
    scene.view_settings.view_transform = "Standard"
    scene.view_settings.look = "None"
    scene.view_settings.exposure = 0.0
    scene.view_settings.gamma = 1.0
    scene.render.bake.use_selected_to_active = True
    scene.render.bake.use_clear = True
    scene.render.bake.cage_extrusion = cage_extrusion
    scene.render.bake.max_ray_distance = cage_extrusion * 2.5
    scene.render.bake.margin = 16
    scene.render.bake.margin_type = "EXTEND"

    bpy.ops.object.select_all(action="DESELECT")
    src_obj.select_set(True)
    tgt_obj.select_set(True)
    bpy.context.view_layer.objects.active = tgt_obj
    bpy.ops.object.bake(type="EMIT")

    px = np.empty(tex_size * tex_size * 4, dtype=np.float32)
    bake_img.pixels.foreach_get(px)
    rgba = px.reshape(tex_size, tex_size, 4)

    rgb_filled = flood_fill_unbaked_pixels(rgba)
    rgba[:, :, :3] = rgb_filled
    rgba[:, :, 3] = 1.0
    bake_img.pixels.foreach_set(rgba.ravel())
    bake_img.update()

    os.makedirs(os.path.dirname(out_png_path), exist_ok=True)
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGB"
    scene.render.image_settings.color_depth = "8"
    bake_img.save_render(out_png_path, scene=scene)
    print(f"[cycles-bake] {species_name}: saved {tex_size}x{tex_size} raw UV pelt -> {out_png_path}")
    return bake_img


def sample_image_to_point_attribute(me, img):
    """Samples an sRGB/linear Blender Image via active UV onto POINT FLOAT_COLOR `BakeCoat` (linear RGB)."""
    if img is None or not me.uv_layers.active:
        return False
    w, h, ch = img.size[0], img.size[1], img.channels
    px = np.empty(w * h * ch, dtype=np.float32)
    img.pixels.foreach_get(px)
    tex = px.reshape(h, w, ch)[:, :, :3]
    if not img.is_float and img.colorspace_settings.name.lower() == "srgb":
        tex = np.where(tex <= 0.04045, tex / 12.92, np.power((tex + 0.055) / 1.055, 2.4)).astype(np.float32)

    n_loops = len(me.loops)
    n_verts = len(me.vertices)
    uvs = np.empty(n_loops * 2, dtype=np.float32)
    me.uv_layers.active.data.foreach_get("uv", uvs)
    uvs = uvs.reshape(-1, 2)
    l_verts = np.empty(n_loops, dtype=np.int32)
    me.loops.foreach_get("vertex_index", l_verts)

    gx = np.clip(uvs[:, 0], 0.0, 1.0) * (w - 1)
    gy = np.clip(uvs[:, 1], 0.0, 1.0) * (h - 1)
    x0 = np.floor(gx).astype(np.int32)
    y0 = np.floor(gy).astype(np.int32)
    x1 = np.minimum(x0 + 1, w - 1)
    y1 = np.minimum(y0 + 1, h - 1)
    fx = (gx - x0)[:, None]
    fy = (gy - y0)[:, None]
    samp = (tex[y0, x0] * (1.0 - fx) + tex[y0, x1] * fx) * (1.0 - fy) + (tex[y1, x0] * (1.0 - fx) + tex[y1, x1] * fx) * fy

    cnt = np.maximum(np.bincount(l_verts, minlength=n_verts), 1).astype(np.float32)
    rgba = np.ones((n_verts, 4), dtype=np.float32)
    for c in range(3):
        rgba[:, c] = np.bincount(l_verts, weights=samp[:, c], minlength=n_verts) / cnt

    attr = me.color_attributes.get("BakeCoat")
    if attr is None:
        attr = me.color_attributes.new(name="BakeCoat", type="FLOAT_COLOR", domain="POINT")
    attr.data.foreach_set("color", rgba.ravel())
    return True


def extract_part_records(bm, part_fn, coat_fn):
    bmesh.ops.triangulate(bm, faces=bm.faces[:])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    bm.verts.ensure_lookup_table()
    bm.faces.ensure_lookup_table()
    bm.normal_update()
    uv_layer = bm.loops.layers.uv.active
    verts = []
    indices = []
    vert_map = {}

    def get_corner(loop):
        v = loop.vert
        if uv_layer is not None:
            uv = loop[uv_layer].uv
            u_gpu = max(0.0, min(1.0, float(uv.x)))
            v_bl = max(0.0, min(1.0, float(uv.y)))
            v_gpu = 1.0 - v_bl
            key = (v.index, int(round(u_gpu * 4095.0)), int(round(v_gpu * 4095.0)))
        else:
            u_gpu, v_gpu = 0.0, 0.0
            key = (v.index, 0, 0)
        idx = vert_map.get(key)
        if idx is None:
            p = v.co
            n = v.normal.normalized() if v.normal.length > 1e-6 else Vector((0, 1, 0))
            part_val = part_fn(p) if callable(part_fn) else float(part_fn)
            coat_val = coat_fn(v.index, p, n)
            idx = len(verts)
            verts.append((p.x, p.y, p.z, n.x, n.y, n.z, part_val, coat_val, u_gpu, v_gpu))
            vert_map[key] = idx
        return idx

    for f in bm.faces:
        l0, l1, l2 = f.loops[0], f.loops[1], f.loops[2]
        v0, v1, v2 = l0.vert, l1.vert, l2.vert
        fn = (v1.co - v0.co).cross(v2.co - v0.co)
        avg_n = v0.normal + v1.normal + v2.normal
        if avg_n.length < 1e-6:
            avg_n = fn
        i0, i1, i2 = get_corner(l0), get_corner(l1), get_corner(l2)
        if fn.dot(avg_n) < 0:
            indices.extend([i0, i2, i1])
        else:
            indices.extend([i0, i1, i2])
    return verts, indices


# ------------------------------------------------------------------ Tripo H3.1 import + clean unwrap
def import_tripo_wildlife(glb_path, spec, raw_pelt_dir, export_raw_pelts):
    clear_scene()
    bpy.ops.import_scene.gltf(filepath=glb_path)
    meshes = [o for o in bpy.context.scene.objects if o.type == "MESH"]
    if not meshes:
        return None, None
    bpy.ops.object.select_all(action="DESELECT")
    for m in meshes:
        m.select_set(True)
    bpy.context.view_layer.objects.active = meshes[0]
    if len(meshes) > 1:
        bpy.ops.object.join()
    src_obj = bpy.context.view_layer.objects.active
    src_obj.name = f"{spec['name']}_source"
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)

    # 1. Align into Waterworld coordinates BEFORE duplicating so Cycles selected-to-active raycasts match 1:1
    n_sv = len(src_obj.data.vertices)
    co_flat = np.empty(n_sv * 3, dtype=np.float32)
    src_obj.data.vertices.foreach_get("co", co_flat)
    if spec["rigKind"] == RIG_BIRD:
        ww_pts, scale = align_bird_waterworld(co_flat.reshape(-1, 3), spec["wingSpan"], spec["name"])
    else:
        low_frac = 0.48 if spec["name"] == "camel" else (0.50 if spec["name"] == "deer" else 0.58)
        ww_pts, scale = align_quadruped_waterworld(co_flat.reshape(-1, 3), spec["height"], low_frac=low_frac, species_name=spec["name"])
    src_obj.data.vertices.foreach_set("co", ww_pts.ravel())
    src_obj.data.update()

    imgs = [im for im in bpy.data.images if im.size[0] >= 256 and im.size[1] >= 256]
    src_img = next((im for im in imgs if "basecolor" in im.name.lower() or "color" in im.name.lower()), imgs[0]) if imgs else None

    # 2. Weld UV seams, decimate to target face budget, and repair to strict watertight 2-manifold
    tgt_mesh = src_obj.data.copy()
    tgt_mesh.name = f"{spec['name']}_target_mesh"
    tgt_obj = bpy.data.objects.new(f"{spec['name']}_target", tgt_mesh)
    bpy.context.collection.objects.link(tgt_obj)
    bpy.ops.object.select_all(action="DESELECT")
    tgt_obj.select_set(True)
    bpy.context.view_layer.objects.active = tgt_obj

    while len(tgt_obj.data.uv_layers) > 0:
        tgt_obj.data.uv_layers.remove(tgt_obj.data.uv_layers[0])

    weld = tgt_obj.modifiers.new(name="WeldUVSeams", type="WELD")
    weld.merge_threshold = 0.00012 * scale
    bpy.ops.object.modifier_apply(modifier=weld.name)

    target_faces = spec["targetFaces"]
    if len(tgt_obj.data.polygons) > target_faces:
        dec = tgt_obj.modifiers.new(name="TripoDec", type="DECIMATE")
        dec.decimate_type = "COLLAPSE"
        dec.ratio = float(target_faces) / float(len(tgt_obj.data.polygons))
        dec.use_collapse_triangulate = True
        bpy.ops.object.modifier_apply(modifier=dec.name)

    bm_clean = bmesh.new()
    bm_clean.from_mesh(tgt_obj.data)
    # Pre-weld any sub-quantization vertex pairs (<= 2.2 * POS_SCALE) and snap to exact POS_SCALE grid
    # BEFORE manifold repair so binary int16 packing can never collapse two vertices onto one grid cell.
    inv_q = 1.0 / POS_SCALE
    for _qpass in range(3):
        bmesh.ops.remove_doubles(bm_clean, verts=bm_clean.verts[:], dist=POS_SCALE * 2.2)
        make_strict_closed_manifold(bm_clean)
        for v in bm_clean.verts:
            v.co.x = round(v.co.x * inv_q) * POS_SCALE
            v.co.y = round(v.co.y * inv_q) * POS_SCALE
            v.co.z = round(v.co.z * inv_q) * POS_SCALE
        # Verify zero duplicate quantized positions remain
        seen_q = set()
        has_dup = False
        for v in bm_clean.verts:
            k = (int(round(v.co.x * inv_q)), int(round(v.co.y * inv_q)), int(round(v.co.z * inv_q)))
            if k in seen_q:
                has_dup = True
                break
            seen_q.add(k)
        if not has_dup:
            break
    bm_clean.edges.ensure_lookup_table()
    bm_clean.verts.ensure_lookup_table()
    b_edges = sum(1 for e in bm_clean.edges if e.is_boundary)
    nm_edges = sum(1 for e in bm_clean.edges if not e.is_manifold)
    bm_clean.to_mesh(tgt_obj.data)
    bm_clean.free()
    tgt_obj.data.update()

    # 3. Clean anatomical UV unwrapping via SLIM MINIMUM_STRETCH
    tgt_obj.data.uv_layers.new(name="CleanWildlifeUV")
    if spec["rigKind"] == RIG_BIRD:
        mark_bird_plumage_seams(tgt_obj, spec["name"], spec["wingSpan"])
    else:
        mark_quadruped_pelt_seams(tgt_obj, spec["height"], spec["name"])

    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.unwrap(method="MINIMUM_STRETCH", margin=0.025, iterations=14)
    bpy.ops.uv.select_all(action="SELECT")
    bpy.ops.uv.average_islands_scale()
    bpy.ops.uv.pack_islands(margin=0.025, rotate=True)
    bpy.ops.object.mode_set(mode="OBJECT")

    # Measure UV stats
    bm_uv = bmesh.new()
    bm_uv.from_mesh(tgt_obj.data)
    uv_lay = bm_uv.loops.layers.uv.active
    uv_area = 0.0
    for f in bm_uv.faces:
        u0, u1, u2 = [l[uv_lay].uv for l in f.loops]
        uv_area += 0.5 * abs((u1.x - u0.x) * (u2.y - u0.y) - (u2.x - u0.x) * (u1.y - u0.y))
    bm_uv.free()
    print(
        f"[tripo] {spec['name']}: {len(tgt_obj.data.vertices)} verts, {len(tgt_obj.data.polygons)} tris, "
        f"boundary={b_edges}, non_manifold={nm_edges}, uv_area={uv_area:.3f}"
    )

    # 4. Bake raw UV pelt PNG for Nano Banana 3 (always if --export-raw-pelts or missing)
    raw_png = os.path.join(raw_pelt_dir, f"wildlife-{spec['name']}-raw.png")
    nb3_albedo = os.path.join(OUT_TEX_DIR, f"wildlife-{spec['name']}.jpg")
    cage_ext = 0.012 if spec["name"] in ("rabbit", "pigeon") else 0.028
    bake_img = None
    if src_img and (export_raw_pelts or not os.path.isfile(raw_png) or not os.path.isfile(nb3_albedo)):
        bake_img = bake_clean_pelt_texture(src_obj, tgt_obj, src_img, spec["name"], raw_png, tex_size=1024, cage_extrusion=cage_ext)

    # Prefer final NB3 de-lit albedo when sampling BakeCoat vertex colors (so FAR & SPLAT match NB3 1:1!)
    coat_img = None
    if os.path.isfile(nb3_albedo):
        coat_img = bpy.data.images.load(nb3_albedo)
        coat_img.colorspace_settings.name = "sRGB"
        print(f"[nb3-coat] {spec['name']}: sampling BakeCoat from de-lit NB3 albedo {nb3_albedo}")
    elif bake_img is not None:
        coat_img = bake_img

    has_tex = sample_image_to_point_attribute(tgt_obj.data, coat_img) if coat_img else False
    me = tgt_obj.data
    n_v = len(me.vertices)
    vert_rgb = None
    attr = me.color_attributes.get("BakeCoat") if has_tex else None
    if attr is not None and attr.domain == "POINT" and len(attr.data) == n_v:
        raw_c = np.empty(n_v * 4, dtype=np.float32)
        attr.data.foreach_get("color", raw_c)
        vert_rgb = raw_c.reshape(-1, 4)[:, :3].copy()

    bm = bmesh.new()
    bm.from_mesh(me)
    bmesh.ops.triangulate(bm, faces=bm.faces[:])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    bm.verts.ensure_lookup_table()
    bm.edges.ensure_lookup_table()
    bm.faces.ensure_lookup_table()
    bm.normal_update()

    bpy.data.objects.remove(tgt_obj, do_unlink=True)
    bpy.data.objects.remove(src_obj, do_unlink=True)
    return bm, vert_rgb


# ------------------------------------------------------------------ procedural Blender voxel fallback
def add_tube(bm, points, radii, segs=14):
    rings = []
    n = len(points)
    for i, (pt, rad) in enumerate(zip(points, radii)):
        p = Vector(pt)
        if i == 0:
            tan = (Vector(points[1]) - p).normalized()
        elif i == n - 1:
            tan = (p - Vector(points[i - 1])).normalized()
        else:
            tan = (Vector(points[i + 1]) - Vector(points[i - 1])).normalized()
        ref = Vector((0, 0, 1)) if abs(tan.z) < 0.9 else Vector((1, 0, 0))
        side = tan.cross(ref).normalized()
        perp = side.cross(tan).normalized()
        rx = rad[0] if isinstance(rad, (tuple, list)) else rad
        ry = rad[1] if isinstance(rad, (tuple, list)) else rad
        ring = [bm.verts.new(p + side * (math.cos(2 * math.pi * s / segs) * rx) + perp * (math.sin(2 * math.pi * s / segs) * ry)) for s in range(segs)]
        rings.append(ring)
    for i in range(n - 1):
        for s in range(segs):
            sn = (s + 1) % segs
            bm.faces.new([rings[i][s], rings[i][sn], rings[i + 1][sn], rings[i + 1][s]])
    c0 = bm.verts.new(Vector(points[0]))
    c1 = bm.verts.new(Vector(points[-1]))
    for s in range(segs):
        sn = (s + 1) % segs
        bm.faces.new([c0, rings[0][sn], rings[0][s]])
        bm.faces.new([c1, rings[-1][s], rings[-1][sn]])


def add_ellipsoid(bm, center, radii, rot_euler=(0.0, 0.0, 0.0), u_segs=16, v_segs=10):
    res = bmesh.ops.create_uvsphere(bm, u_segments=u_segs, v_segments=v_segs, radius=1.0)
    cx, cy, cz = center
    rx, ry, rz = radii
    ex, ey, ez = rot_euler
    cx_r, sx_r = math.cos(ex), math.sin(ex)
    cy_r, sy_r = math.cos(ey), math.sin(ey)
    cz_r, sz_r = math.cos(ez), math.sin(ez)
    for v in res["verts"]:
        x, y, z = v.co.x * rx, v.co.y * ry, v.co.z * rz
        y, z = y * cx_r - z * sx_r, y * sx_r + z * cx_r
        x, z = x * cy_r + z * sy_r, -x * sy_r + z * cy_r
        x, y = x * cz_r - y * sz_r, x * sz_r + y * cz_r
        v.co = Vector((cx + x, cy + y, cz + z))


def voxel_fallback_finalize(bm, spec):
    """Voxel-unifies a procedural BMesh into a watertight manifold and applies clean anatomical UVs."""
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    mesh = bpy.data.meshes.new(spec["name"] + "_fb")
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(spec["name"] + "_fb_obj", mesh)
    bpy.context.collection.objects.link(obj)
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)

    rem = obj.modifiers.new(name="VoxelUnify", type="REMESH")
    rem.mode = "VOXEL"
    rem.voxel_size = spec["fallbackVoxel"]
    rem.adaptivity = 0.001
    bpy.ops.object.modifier_apply(modifier=rem.name)

    sm = obj.modifiers.new(name="OrganicSmooth", type="SMOOTH")
    sm.factor = 0.40
    sm.iterations = 3
    bpy.ops.object.modifier_apply(modifier=sm.name)

    if len(obj.data.polygons) > spec["targetFaces"]:
        dec = obj.modifiers.new(name="TargetPoly", type="DECIMATE")
        dec.decimate_type = "COLLAPSE"
        dec.ratio = float(spec["targetFaces"]) / float(len(obj.data.polygons))
        dec.use_collapse_triangulate = True
        bpy.ops.object.modifier_apply(modifier=dec.name)

    out_bm = bmesh.new()
    out_bm.from_mesh(obj.data)
    make_strict_closed_manifold(out_bm)
    if spec["rigKind"] == RIG_QUADRUPED:
        min_y = min((v.co.y for v in out_bm.verts), default=0.0)
        for v in out_bm.verts:
            v.co.y -= min_y
    out_bm.to_mesh(obj.data)
    out_bm.free()
    obj.data.update()

    obj.data.uv_layers.new(name="CleanWildlifeUV")
    if spec["rigKind"] == RIG_BIRD:
        mark_bird_plumage_seams(obj, spec["name"], spec["wingSpan"])
    else:
        mark_quadruped_pelt_seams(obj, spec["height"], spec["name"])
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.unwrap(method="MINIMUM_STRETCH", margin=0.025, iterations=12)
    bpy.ops.uv.pack_islands(margin=0.025, rotate=True)
    bpy.ops.object.mode_set(mode="OBJECT")

    bm_res = bmesh.new()
    bm_res.from_mesh(obj.data)
    bmesh.ops.triangulate(bm_res, faces=bm_res.faces[:])
    bmesh.ops.recalc_face_normals(bm_res, faces=bm_res.faces[:])
    bm_res.verts.ensure_lookup_table()
    bm_res.faces.ensure_lookup_table()
    bm_res.normal_update()
    bpy.data.objects.remove(obj, do_unlink=True)
    return bm_res


def build_fallback_mesh(spec):
    """Watertight Blender voxel-sculpt fallback for each of deer, rabbit, pigeon, gull."""
    clear_scene()
    bm = bmesh.new()
    name = spec["name"]
    if name == "deer":
        # Graceful European red deer stag: slender body, arched neck, head, 4 slender legs, branching antlers, short tail
        add_ellipsoid(bm, (0.0, 0.90, 0.0), (0.20, 0.24, 0.56))
        add_tube(bm, [(0.0, 0.95, 0.36), (0.0, 1.15, 0.52), (0.0, 1.28, 0.62)], [(0.11, 0.13), (0.085, 0.10), (0.068, 0.075)], segs=16)
        add_ellipsoid(bm, (0.0, 1.29, 0.72), (0.065, 0.068, 0.135), rot_euler=(0.15, 0.0, 0.0))
        add_tube(bm, [(0.0, 0.96, -0.52), (0.0, 0.85, -0.60)], [0.04, 0.02], segs=10)
        for sx in (-1.0, 1.0):
            add_tube(bm, [(sx * 0.06, 1.35, 0.64), (sx * 0.14, 1.41, 0.60)], [0.022, 0.008], segs=8)
            add_tube(bm, [(sx * 0.045, 1.36, 0.66), (sx * 0.16, 1.46, 0.65), (sx * 0.24, 1.56, 0.60), (sx * 0.21, 1.62, 0.58)], [0.018, 0.015, 0.012, 0.006], segs=8)
            add_tube(bm, [(sx * 0.15, 1.45, 0.65), (sx * 0.16, 1.50, 0.74)], [0.011, 0.005], segs=6)
            add_tube(bm, [(sx * 0.22, 1.53, 0.62), (sx * 0.28, 1.60, 0.68)], [0.010, 0.005], segs=6)
        for lx, lz in [(-0.12, 0.38), (0.12, 0.38), (-0.13, -0.40), (0.13, -0.40)]:
            add_tube(bm, [(lx, 0.78, lz), (lx, 0.44, lz - (0.04 if lz < 0 else 0.0)), (lx, 0.04, lz), (lx, 0.0, lz + 0.02)], [0.065, 0.032, 0.022, 0.026], segs=12)
    elif name == "rabbit":
        add_ellipsoid(bm, (0.0, 0.125, -0.02), (0.085, 0.078, 0.135))
        add_ellipsoid(bm, (0.0, 0.18, 0.115), (0.052, 0.050, 0.068))
        add_ellipsoid(bm, (0.0, 0.13, -0.155), (0.036, 0.036, 0.038))
        for sx in (-1.0, 1.0):
            add_tube(bm, [(sx * 0.026, 0.22, 0.095), (sx * 0.042, 0.29, 0.075), (sx * 0.048, 0.34, 0.060)], [(0.018, 0.010), (0.020, 0.008), (0.010, 0.005)], segs=10)
            add_tube(bm, [(sx * 0.045, 0.10, 0.08), (sx * 0.045, 0.02, 0.09), (sx * 0.045, 0.005, 0.115)], [0.020, 0.015, 0.016], segs=10)
            add_tube(bm, [(sx * 0.062, 0.09, -0.08), (sx * 0.062, 0.02, -0.10), (sx * 0.062, 0.008, -0.03)], [0.035, 0.022, 0.016], segs=10)
    else:
        # Bird (pigeon or gull) in symmetrical level open-wing flight T-pose
        sp = spec["wingSpan"]
        hs = sp * 0.5
        bl = 0.34 if name == "pigeon" else 0.58
        add_ellipsoid(bm, (0.0, 0.0, 0.0), (bl * 0.15, bl * 0.14, bl * 0.32))
        add_ellipsoid(bm, (0.0, bl * 0.05, bl * 0.34), (bl * 0.085, bl * 0.085, bl * 0.10))
        add_tube(bm, [(0.0, bl * 0.04, bl * 0.42), (0.0, bl * 0.03, bl * 0.50)], [bl * 0.028, bl * 0.006], segs=8)
        # Fanned tail
        add_tube(bm, [(0.0, 0.0, -bl * 0.26), (0.0, 0.0, -bl * 0.52)], [(bl * 0.08, bl * 0.02), (bl * 0.16, bl * 0.01)], segs=12)
        # Left and right airfoil wings
        for sx in (-1.0, 1.0):
            add_tube(
                bm,
                [(sx * hs * 0.12, 0.0, 0.02 * bl), (sx * hs * 0.48, 0.015 * bl, 0.01 * bl), (sx * hs * 0.85, 0.02 * bl, -0.04 * bl), (sx * hs, 0.025 * bl, -0.09 * bl)],
                [(bl * 0.15, bl * 0.028), (bl * 0.14, bl * 0.020), (bl * 0.09, bl * 0.012), (bl * 0.025, bl * 0.006)],
                segs=12,
            )
    return voxel_fallback_finalize(bm, spec)


# ------------------------------------------------------------------ species catalogue & binary packing
SPECIES_SPECS = [
    {
        "name": "deer",
        "rigKind": RIG_QUADRUPED,
        "height": 1.62,
        "wingSpan": 0.0,
        "targetFaces": 11000,
        "fallbackVoxel": 0.012,
        "defaultColor": (0.28, 0.15, 0.08),
    },
    {
        "name": "rabbit",
        "rigKind": RIG_QUADRUPED,
        "height": 0.34,
        "wingSpan": 0.0,
        "targetFaces": 7500,
        "fallbackVoxel": 0.0045,
        "defaultColor": (0.30, 0.24, 0.17),
    },
    {
        "name": "pigeon",
        "rigKind": RIG_BIRD,
        "height": 0.16,
        "wingSpan": 0.66,
        "targetFaces": 7500,
        "fallbackVoxel": 0.0045,
        "defaultColor": (0.28, 0.31, 0.36),
    },
    {
        "name": "gull",
        "rigKind": RIG_BIRD,
        "height": 0.24,
        "wingSpan": 1.38,
        "targetFaces": 8500,
        "fallbackVoxel": 0.0065,
        "defaultColor": (0.76, 0.77, 0.79),
    },
    {
        "name": "camel",
        "rigKind": RIG_QUADRUPED,
        "height": 2.12,
        "wingSpan": 0.0,
        "targetFaces": 11000,
        "fallbackVoxel": 0.015,
        "defaultColor": (0.48, 0.34, 0.20),
    },
    {
        "name": "parrot",
        "rigKind": RIG_BIRD,
        "height": 0.22,
        "wingSpan": 0.94,
        "targetFaces": 8500,
        "fallbackVoxel": 0.0055,
        "defaultColor": (0.64, 0.10, 0.08),
    },
    {
        "name": "pelican",
        "rigKind": RIG_BIRD,
        "height": 0.34,
        "wingSpan": 2.08,
        "targetFaces": 9500,
        "fallbackVoxel": 0.0085,
        "defaultColor": (0.42, 0.37, 0.32),
    },
]


def build_species(spec, tripo_dir, raw_pelt_dir, export_raw_pelts):
    name = spec["name"]
    glb = find_tripo_glb(tripo_dir, name)
    vert_rgb = None
    if glb:
        print(f"[tripo] Importing {name} GLB: {glb}")
        bm, vert_rgb = import_tripo_wildlife(glb, spec, raw_pelt_dir, export_raw_pelts)
    else:
        print(f"[fallback] Building procedural watertight voxel sculpt for {name}")
        bm = build_fallback_mesh(spec)

    if spec["rigKind"] == RIG_BIRD:
        rig = measure_bird_rig(bm, spec["wingSpan"], name)
        part_fn = lambda p: classify_bird_part(p, rig)
        print(
            f"[rig] {name} (bird): wingSpan={rig['wingSpan']} rootX={rig['wingRootX']} "
            f"wristX={rig['wingWristX']} wingY={rig['legY']} wingZ={rig['frontZ']} "
            f"tailZ={rig['backZ']} head={rig['neckPivot']} bodyLen={rig['bodyLength']}"
        )
    else:
        rig = measure_quadruped_rig(bm, spec["height"], name)
        part_fn = lambda p: classify_quadruped_part(p, rig, name)
        print(
            f"[rig] {name} (quadruped): height={rig['height']} neckPivot={rig['neckPivot']} "
            f"legY={rig['legY']} frontZ={rig['frontZ']} backZ={rig['backZ']} leg_top_y={rig['leg_top_y']:.4f}"
        )

    def_r, def_g, def_b = spec["defaultColor"]

    def coat_fn(i, p, n):
        if vert_rgb is not None:
            return pack_rgb555(vert_rgb[i, 0], vert_rgb[i, 1], vert_rgb[i, 2])
        return pack_rgb555(def_r, def_g, def_b)

    verts, indices = extract_part_records(bm, part_fn, coat_fn)
    bm.free()
    return {**spec, **rig, "verts": verts, "indices": indices}


def read_existing_species_chunks(bin_path):
    """Reads raw per-species binary chunks from an existing game-1550.bin so incremental merges
    preserve existing Tripo-baked species bit-for-bit without requiring archived GLBs on disk.
    """
    if not os.path.isfile(bin_path):
        return []
    raw = open(bin_path, "rb").read()
    if len(raw) < 16:
        return []
    magic, ver, count, _scale = struct.unpack_from("<4sIIf", raw, 0)
    if magic != GAME_MAGIC or ver != GAME_VERSION:
        return []
    off = 16
    chunks = []
    for _ in range(count):
        start = off
        vc, ic, _rk, idx_flags = struct.unpack_from("<4I", raw, off + 48)
        off += 64 + vc * 20
        off += ic * 4 if (idx_flags & 1) else (ic * 2 + ((ic * 2) % 4))
        chunks.append(raw[start:off])
    return chunks


def pack_wildlife_game_binary(species_list, out_path, existing_by_index=None):
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    name_to_idx = {s["name"]: i for i, s in enumerate(SPECIES_SPECS)}
    built_by_idx = {name_to_idx[sp["name"]]: sp for sp in species_list if sp["name"] in name_to_idx}
    total_count = len(SPECIES_SPECS) if existing_by_index else len(species_list)
    chunks = [struct.pack("<4sIIf", GAME_MAGIC, GAME_VERSION, total_count, POS_SCALE)]
    inv_scale = 1.0 / POS_SCALE

    ordered = [built_by_idx.get(i) for i in range(total_count)] if existing_by_index else list(species_list)
    for idx_pos, sp in enumerate(ordered):
        if sp is None:
            if existing_by_index and idx_pos < len(existing_by_index):
                print(f"[pack] Preserving existing Tripo binary record #{idx_pos} ({SPECIES_SPECS[idx_pos]['name']}, {len(existing_by_index[idx_pos]) / 1024.0:.1f} KB)")
                chunks.append(existing_by_index[idx_pos])
                continue
            raise RuntimeError(f"Missing species #{idx_pos} during wildlife binary pack")
        raw_verts = sp["verts"]
        verts = []
        q_pos = []
        for r in raw_verts:
            qx = max(-32767, min(32767, int(round(r[0] * inv_scale)))) * POS_SCALE
            qy = max(-32767, min(32767, int(round(r[1] * inv_scale)))) * POS_SCALE
            qz = max(-32767, min(32767, int(round(r[2] * inv_scale)))) * POS_SCALE
            verts.append((qx, qy, qz, r[3], r[4], r[5], r[6], r[7], r[8], r[9]))
            q_pos.append(Vector((qx, qy, qz)))

        clean_indices = []
        raw_idx = sp["indices"]
        for k in range(0, len(raw_idx), 3):
            a, b, c = raw_idx[k], raw_idx[k + 1], raw_idx[k + 2]
            if a == b or b == c or c == a:
                continue
            area2 = (q_pos[b] - q_pos[a]).cross(q_pos[c] - q_pos[a]).length
            if area2 > 1e-9:
                clean_indices.extend([a, b, c])

        vc = len(verts)
        ic = len(clean_indices)
        use_u32 = vc >= 65535
        print(f"[pack] {sp['name']}: {vc} verts, {ic // 3} tris (rigKind={sp['rigKind']})")
        meta = struct.pack(
            "<12f4I",
            sp["neckPivot"][0], sp["neckPivot"][1], sp["neckPivot"][2],
            sp["legY"], sp["frontZ"], sp["backZ"],
            sp["height"], sp["wingSpan"], sp["wingRootX"], sp["wingWristX"],
            sp["tailY"], sp["bodyLength"],
            vc, ic, sp["rigKind"], 1 if use_u32 else 0,
        )
        chunks.append(meta)

        v_buf = bytearray(vc * 20)
        for i, r in enumerate(verts):
            px = max(-32767, min(32767, int(round(r[0] * inv_scale))))
            py = max(-32767, min(32767, int(round(r[1] * inv_scale))))
            pz = max(-32767, min(32767, int(round(r[2] * inv_scale))))
            nx = max(-16384, min(16384, int(round(r[3] * 16384.0))))
            ny = max(-16384, min(16384, int(round(r[4] * 16384.0))))
            nz = max(-16384, min(16384, int(round(r[5] * 16384.0))))
            pt = max(-32767, min(32767, int(round(r[6] * 1000.0))))
            ct = max(-32767, min(32767, int(round(r[7]))))
            u16 = max(0, min(65535, int(round(max(0.0, min(1.0, r[8])) * 65535.0))))
            v16 = max(0, min(65535, int(round(max(0.0, min(1.0, r[9])) * 65535.0))))
            struct.pack_into("<8h2H", v_buf, i * 20, px, py, pz, nx, ny, nz, pt, ct, u16, v16)
        chunks.append(bytes(v_buf))

        if use_u32:
            i_buf = bytearray(ic * 4)
            for k, val in enumerate(clean_indices):
                struct.pack_into("<I", i_buf, k * 4, val)
        else:
            i_buf = bytearray(ic * 2 + ((ic * 2) % 4))
            for k, val in enumerate(clean_indices):
                struct.pack_into("<H", i_buf, k * 2, val)
        chunks.append(bytes(i_buf))

    blob = b"".join(chunks)
    with open(out_path, "wb") as f:
        f.write(blob)
    print(f"[pack] Wrote {out_path} ({len(blob) / 1024.0:.1f} KB)")


# ------------------------------------------------------------------ multi-angle visual review renderer
def render_turntable_views(species_list, out_dir):
    """Renders crisp studio 3/4-front and profile Cycles views for every baked species (reading the exact
    packed vertices, UVs, NB3 de-lit albedo & OpenGL tangent normal + roughness maps).
    """
    os.makedirs(out_dir, exist_ok=True)
    rendered = {}
    for sp in species_list:
        name = sp["name"]
        clear_scene()
        scene = bpy.context.scene
        scene.render.engine = "CYCLES"
        scene.cycles.device = "CPU"
        scene.cycles.samples = 24
        scene.cycles.use_denoising = False
        scene.render.resolution_x = 512
        scene.render.resolution_y = 512
        scene.render.film_transparent = False
        scene.view_settings.view_transform = "AgX"
        scene.view_settings.exposure = 0.0

        # Soft neutral studio sky world
        world = bpy.data.worlds.new("Studio")
        scene.world = world
        world.use_nodes = True
        bg = world.node_tree.nodes.get("Background")
        if bg:
            bg.inputs["Color"].default_value = (0.86, 0.88, 0.91, 1.0)
            bg.inputs["Strength"].default_value = 0.65

        # Rebuild mesh directly in Blender Z-up from Waterworld (x, y, z) -> Blender (x, -z, y)
        me = bpy.data.meshes.new(name + "_vis")
        ww_verts = sp["verts"]
        bl_verts = [(v[0], -v[2], v[1]) for v in ww_verts]
        tris = [(sp["indices"][k], sp["indices"][k + 1], sp["indices"][k + 2]) for k in range(0, len(sp["indices"]), 3)]
        me.from_pydata(bl_verts, [], tris)
        me.polygons.foreach_set("use_smooth", [True] * len(me.polygons))
        uv_layer = me.uv_layers.new(name="UVMap")
        for poly in me.polygons:
            for li in poly.loop_indices:
                vi = me.loops[li].vertex_index
                uv_layer.data[li].uv = (ww_verts[vi][8], 1.0 - ww_verts[vi][9])
        me.update()

        obj = bpy.data.objects.new(name + "_obj", me)
        bpy.context.collection.objects.link(obj)

        # Attach PBR material using NB3 de-lit albedo + OpenGL tangent normal + roughness
        mat = bpy.data.materials.new(name + "_pbr")
        mat.use_nodes = True
        nt = mat.node_tree
        bsdf = nt.nodes.get("Principled BSDF")
        alb_path = os.path.join(OUT_TEX_DIR, f"wildlife-{name}.jpg")
        det_path = os.path.join(OUT_TEX_DIR, f"wildlife-{name}-detail.webp")
        if os.path.isfile(alb_path):
            t_alb = nt.nodes.new("ShaderNodeTexImage")
            t_alb.image = bpy.data.images.load(alb_path)
            t_alb.image.colorspace_settings.name = "sRGB"
            nt.links.new(t_alb.outputs["Color"], bsdf.inputs["Base Color"])
        if os.path.isfile(det_path):
            t_det = nt.nodes.new("ShaderNodeTexImage")
            t_det.image = bpy.data.images.load(det_path)
            t_det.image.colorspace_settings.name = "Non-Color"
            nrm_node = nt.nodes.new("ShaderNodeNormalMap")
            nrm_node.inputs["Strength"].default_value = 0.85
            nt.links.new(t_det.outputs["Color"], nrm_node.inputs["Color"])
            nt.links.new(nrm_node.outputs["Normal"], bsdf.inputs["Normal"])
            nt.links.new(t_det.outputs["Alpha"], bsdf.inputs["Roughness"])
        obj.data.materials.append(mat)

        # Bounding sphere for tight automatic framing
        pts = np.array(bl_verts, dtype=np.float64)
        lo, hi = pts.min(axis=0), pts.max(axis=0)
        center = Vector(((lo + hi) * 0.5).tolist())
        radius = max(0.08, float(np.linalg.norm(hi - lo) * 0.5))

        # Key + rim sun lights
        def add_light(lname, energy, euler, color=(1.0, 0.98, 0.94)):
            ld = bpy.data.lights.new(lname, type="SUN")
            ld.energy = energy
            ld.color = color
            ld.angle = math.radians(12.0)
            lo_obj = bpy.data.objects.new(lname, ld)
            lo_obj.rotation_euler = euler
            bpy.context.collection.objects.link(lo_obj)

        add_light("KeySun", 2.8, (math.radians(52), math.radians(14), math.radians(-38)), (1.0, 0.97, 0.92))
        add_light("RimSun", 1.1, (math.radians(65), math.radians(-10), math.radians(145)), (0.85, 0.92, 1.0))

        cam_data = bpy.data.cameras.new("Cam")
        cam_data.lens = 58.0
        cam_obj = bpy.data.objects.new("Cam", cam_data)
        bpy.context.collection.objects.link(cam_obj)
        scene.camera = cam_obj

        def look_at(cam_pos):
            cam_obj.location = cam_pos
            direction = (center - cam_pos).normalized()
            cam_obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()

        # In Blender Z-up: Waterworld +Z forward is -Y, +X right is +X, +Y up is +Z
        dist = radius * 2.55
        if sp["rigKind"] == RIG_BIRD:
            # View 1: 3/4 elevated front-top showing full wingspan & head
            v1_pos = center + Vector((dist * 0.55, -dist * 0.72, dist * 0.56))
            # View 2: high dorsal top-back showing upper wings, tail fan, and silhouette
            v2_pos = center + Vector((-dist * 0.28, dist * 0.52, dist * 0.88))
        else:
            # View 1: 3/4 front-right hero angle
            v1_pos = center + Vector((dist * 0.72, -dist * 0.72, dist * 0.24))
            # View 2: clean left-side profile showing full posture, legs, antlers/ears, tail
            v2_pos = center + Vector((-dist * 0.98, -dist * 0.14, dist * 0.18))

        p1 = os.path.join(out_dir, f"{name}_view1.png")
        p2 = os.path.join(out_dir, f"{name}_view2.png")
        scene.render.image_settings.file_format = "PNG"
        look_at(v1_pos)
        scene.render.filepath = p1
        bpy.ops.render.render(write_still=True)
        look_at(v2_pos)
        scene.render.filepath = p2
        bpy.ops.render.render(write_still=True)
        rendered[name] = (p1, p2)
        print(f"[render] {name}: rendered 2 studio views -> {p1}, {p2}")
    return rendered


def main():
    opts = parse_cli()
    selected = [s for s in SPECIES_SPECS if opts["species"] is None or s["name"] in opts["species"]]
    built = [build_species(spec, opts["tripo_dir"], opts["raw_pelt_dir"], opts["export_raw_pelts"]) for spec in selected]
    if opts["species"] is None:
        pack_wildlife_game_binary(built, opts["out_bin"])
    elif opts["merge_existing"]:
        existing = read_existing_species_chunks(opts["out_bin"])
        pack_wildlife_game_binary(built, opts["out_bin"], existing_by_index=existing)
    if opts["render_sheet"]:
        views_dir = os.path.join(os.path.dirname(opts["render_sheet"]), "_wildlife_views")
        render_turntable_views(built, views_dir)


if __name__ == "__main__":
    main()
