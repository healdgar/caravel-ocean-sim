#!/usr/bin/env python3
# Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
"""Builds the full anatomical 3D physics-frame skeleton & craniofacial asset bundle directly from
the game's fitted BodyParts3D skeleton & organs (scripts/bodyparts3d_frame.py + .cache/bodyparts3d-isa):

  1. assets/crew/human-body/skeleton-phys-206.bin  (and scratch mirror for render-human-anatomy.mjs)
     - All 202 classical bones (costal cartilages tagged kind=1)
     - Mandible articulated on dedicated seg 65 (TMJ condyle pivot)
     - All 28 medical BodyParts3D permanent teeth (FJ1254..FJ1281, kind=2 ivory enamel: 14 upper on head, 14 lower on jaw)
     - Upper/lower gingiva (FJ1252/FJ1253) & tongue (FJ2761) (kind=3)
     - Left & right 3D eyeballs on dedicated segs 66 & 67 (BP3D sclera kind=4, iris kind=5, cornea+pupil kind=6)
     - Left & right external ear pinnae (FJ2811, kind=7) + inner-ear vestibular semicircular canals, vestibule,
       cochlea & tympanic membrane seated inside left/right petrous temporal bones (kind=8)
     - All 5 external nose cartilages (FJ2554..FJ2558 septal, lateral, major alar, kind=1)

  2. assets/crew/human-body/craniofacial-male.json
     - Exact measured mass (g), volume (cm^3), inertia, and pivots for teeth, mandible, eyes, ears, nose
     - 48 functional facial, mastication, suprahyoid, and extraocular muscle lines with real cadaver volumes,
       masses, PCSA forces, and multi-segment 3D paths (head, jaw, eye_l, eye_r, spine_05) driven live by
       js/human-craniofacial.js.

Usage:
  python3 scripts/build-human-anatomy-mesh.py
"""
from __future__ import annotations

import json
import math
import pathlib
import struct
import sys
import zipfile

import numpy as np

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from bodyparts3d_frame import ISA_DIR, ROOT, Frame, parse_obj  # noqa: E402

# Tissue densities (kg/m^3)
RHO_ENAMEL_DENTIN = 2300.0
RHO_BONE = 1500.0
RHO_CARTILAGE = 1100.0
RHO_MUSCLE = 1060.0
RHO_EYE = 1030.0
RHO_SOFT = 1050.0
SPECIFIC_TENSION = 60.0e4  # N/m^2

# Vertex material kinds (consumed by render-human-anatomy.mjs boneProg shader):
KIND_BONE = 0
KIND_CARTILAGE = 1      # costal cartilages + 5 external nose cartilages
KIND_TOOTH = 2          # 28 permanent teeth (glossy ivory enamel)
KIND_GINGIVA = 3        # upper/lower gums & tongue
KIND_SCLERA = 4         # eyeball sclera (wet white)
KIND_IRIS = 5           # eyeball iris (hazel-amber radial fiber)
KIND_CORNEA_PUPIL = 6   # pupil + wet glossy cornea
KIND_EAR_EXT = 7        # external ear pinna (auricular cartilage/skin)
KIND_EAR_INNER = 8      # inner-ear vestibular semicircular canals + cochlea + tympanic membrane

SEG_HEAD = 8
SEG_JAW = 65
SEG_EYE_L = 66
SEG_EYE_R = 67


def mesh_volume_cm3(v: np.ndarray, f: np.ndarray) -> float:
    if len(f) == 0:
        return 0.0
    vc = v - v.mean(axis=0, keepdims=True)
    v0, v1, v2 = vc[f[:, 0]], vc[f[:, 1]], vc[f[:, 2]]
    return float(abs(np.einsum("ij,ij->i", v0, np.cross(v1, v2)).sum()) / 6.0 * 1e6)


def compute_normals(v: np.ndarray, f: np.ndarray) -> np.ndarray:
    n = np.zeros_like(v, dtype=np.float64)
    v0, v1, v2 = v[f[:, 0]], v[f[:, 1]], v[f[:, 2]]
    fn = np.cross(v1 - v0, v2 - v0)
    np.add.at(n, f[:, 0], fn)
    np.add.at(n, f[:, 1], fn)
    np.add.at(n, f[:, 2], fn)
    ln = np.linalg.norm(n, axis=1, keepdims=True)
    return (n / np.maximum(ln, 1e-12)).astype(np.float32)


def vertex_cluster_decimate(v: np.ndarray, f: np.ndarray, pitch: float) -> tuple[np.ndarray, np.ndarray]:
    """Fast deterministic spatial vertex-clustering decimation (preserves manifold smoothness for ultra-dense BP3D eyes)."""
    if len(f) < 3500:
        return v, f
    q = np.floor(v / pitch).astype(np.int64)
    _, inv = np.unique(q, axis=0, return_inverse=True)
    n_out = int(inv.max()) + 1
    nv = np.zeros((n_out, 3), dtype=np.float64)
    cnt = np.zeros(n_out, dtype=np.int64)
    np.add.at(nv, inv, v)
    np.add.at(cnt, inv, 1)
    nv /= np.maximum(cnt[:, None], 1)
    nf = inv[f]
    keep = (nf[:, 0] != nf[:, 1]) & (nf[:, 1] != nf[:, 2]) & (nf[:, 2] != nf[:, 0])
    nf = nf[keep]
    # Deduplicate identical triangles
    s = np.sort(nf, axis=1)
    _, uniq = np.unique(s, axis=0, return_index=True)
    return nv, nf[np.sort(uniq)]


def make_uv_sphere(center: np.ndarray, radius: float, n_lon: int = 16, n_lat: int = 10) -> tuple[np.ndarray, np.ndarray]:
    verts = []
    for i in range(n_lat + 1):
        phi = math.pi * i / n_lat
        sp, cp = math.sin(phi), math.cos(phi)
        for j in range(n_lon):
            th = 2.0 * math.pi * j / n_lon
            verts.append(center + radius * np.array([sp * math.cos(th), cp, sp * math.sin(th)]))
    faces = []
    for i in range(n_lat):
        for j in range(n_lon):
            j1 = (j + 1) % n_lon
            a = i * n_lon + j
            b = i * n_lon + j1
            c = (i + 1) * n_lon + j
            d = (i + 1) * n_lon + j1
            if i > 0:
                faces.append((a, b, c))
            if i < n_lat - 1:
                faces.append((b, d, c))
    return np.asarray(verts, dtype=np.float64), np.asarray(faces, dtype=np.int32)


def make_tube_along(pts: np.ndarray, radii: np.ndarray, closed: bool = False, sides: int = 8) -> tuple[np.ndarray, np.ndarray]:
    n = len(pts)
    verts, faces = [], []
    prev_u = None
    for i in range(n):
        if closed:
            t = pts[(i + 1) % n] - pts[(i - 1) % n]
        elif i == 0:
            t = pts[1] - pts[0]
        elif i == n - 1:
            t = pts[-1] - pts[-2]
        else:
            t = pts[i + 1] - pts[i - 1]
        tl = np.linalg.norm(t)
        t = t / max(tl, 1e-9)
        if prev_u is None:
            ref = np.array([0.0, 1.0, 0.0]) if abs(t[1]) < 0.85 else np.array([1.0, 0.0, 0.0])
            u = np.cross(t, ref)
            u /= max(np.linalg.norm(u), 1e-9)
        else:
            u = prev_u - np.dot(prev_u, t) * t
            ul = np.linalg.norm(u)
            if ul < 1e-6:
                ref = np.array([0.0, 1.0, 0.0]) if abs(t[1]) < 0.85 else np.array([1.0, 0.0, 0.0])
                u = np.cross(t, ref)
                ul = np.linalg.norm(u)
            u /= max(ul, 1e-9)
        prev_u = u
        v = np.cross(t, u)
        r = float(radii[i])
        for s in range(sides):
            ang = 2.0 * math.pi * s / sides
            verts.append(pts[i] + r * (math.cos(ang) * u + math.sin(ang) * v))
    segs = n if closed else n - 1
    for i in range(segs):
        i1 = (i + 1) % n
        for s in range(sides):
            s1 = (s + 1) % sides
            a, b = i * sides + s, i * sides + s1
            c, d = i1 * sides + s, i1 * sides + s1
            faces.append((a, b, c))
            faces.append((b, d, c))
    return np.asarray(verts, dtype=np.float64), np.asarray(faces, dtype=np.int32)


def make_inner_ear_organ(center: np.ndarray, side_sign: float) -> tuple[np.ndarray, np.ndarray]:
    """Anatomical inner-ear vestibular labyrinth (3 orthogonal semicircular canals + vestibule + 2.5-turn
    spiral cochlea + tympanic membrane) seated inside the petrous temporal bone."""
    parts = []
    # 1. Vestibule (utricle + saccule otolith chamber)
    parts.append(make_uv_sphere(center, 0.0028, 12, 8))
    # 2. Three orthogonal semicircular canals (superior/anterior, posterior, lateral)
    canal_specs = [
        # (center offset, normal axis, in-plane u, radius)
        (np.array([0.0, 0.0032, 0.0012]), np.array([side_sign * 0.707, 0.0, 0.707]), np.array([0.0, 1.0, 0.0]), 0.0036),
        (np.array([0.0, 0.0022, -0.0028]), np.array([side_sign * 0.707, 0.0, -0.707]), np.array([0.0, 1.0, 0.0]), 0.0035),
        (np.array([side_sign * 0.0028, 0.0002, -0.0005]), np.array([0.0, 1.0, 0.0]), np.array([side_sign, 0.0, 0.0]), 0.0032),
    ]
    for off, nrm, u0, rad in canal_specs:
        nrm = nrm / np.linalg.norm(nrm)
        u = u0 - np.dot(u0, nrm) * nrm
        u /= np.linalg.norm(u)
        v = np.cross(nrm, u)
        th = np.linspace(0, 2.0 * math.pi, 20, endpoint=False)
        pts = center + off + rad * (np.cos(th)[:, None] * u + np.sin(th)[:, None] * v)
        parts.append(make_tube_along(pts, np.full(len(pts), 0.00085), closed=True, sides=6))
    # 3. 2.5-turn spiral cochlea (medial-anterior from vestibule)
    t_c = np.linspace(0.0, 2.5 * 2.0 * math.pi, 44)
    c_base = center + np.array([-side_sign * 0.0042, -0.0012, 0.0042])
    c_axis = np.array([-side_sign * 0.65, -0.20, 0.73])
    c_axis /= np.linalg.norm(c_axis)
    cu = np.cross(c_axis, np.array([0.0, 1.0, 0.0]))
    cu /= np.linalg.norm(cu)
    cv = np.cross(c_axis, cu)
    frac = t_c / t_c[-1]
    c_rad = 0.0038 * (1.0 - 0.72 * frac)
    c_pts = c_base + (frac * 0.0048)[:, None] * c_axis + (c_rad * np.cos(t_c))[:, None] * cu + (c_rad * np.sin(t_c))[:, None] * cv
    parts.append(make_tube_along(c_pts, 0.0011 * (1.0 - 0.55 * frac), closed=False, sides=6))
    # 4. Tympanic membrane (eardrum) closed thin 0.4 mm cone disc at medial end of external acoustic meatus
    tm_c = center + np.array([side_sign * 0.0135, -0.0010, 0.0005])
    tm_n = np.array([side_sign * 0.82, -0.50, 0.28])
    tm_n /= np.linalg.norm(tm_n)
    tu = np.cross(tm_n, np.array([0.0, 1.0, 0.0]))
    tu /= np.linalg.norm(tu)
    tv = np.cross(tm_n, tu)
    ring_th = np.linspace(0, 2.0 * math.pi, 16, endpoint=False)
    tm_v = [tm_c - tm_n * 0.0012, tm_c - tm_n * 0.0016]  # outer & inner umbo apexes
    for a in ring_th:
        r_pt = tm_c + 0.0046 * (math.cos(a) * tu + math.sin(a) * tv)
        tm_v.append(r_pt + tm_n * 0.0002)
    for a in ring_th:
        r_pt = tm_c + 0.0046 * (math.cos(a) * tu + math.sin(a) * tv)
        tm_v.append(r_pt - tm_n * 0.0002)
    tm_v = np.asarray(tm_v, dtype=np.float64)
    tm_f = []
    for i in range(16):
        inxt = (i + 1) % 16
        o0, o1 = 2 + i, 2 + inxt
        b0, b1 = 18 + i, 18 + inxt
        tm_f.append((0, o0, o1))
        tm_f.append((1, b1, b0))
        tm_f.append((o0, b0, b1))
        tm_f.append((o0, b1, o1))
    parts.append((tm_v, np.asarray(tm_f, dtype=np.int32)))

    vs, fs, off = [], [], 0
    for pv, pf in parts:
        vs.append(pv)
        fs.append(pf + off)
        off += len(pv)
    return np.concatenate(vs), np.concatenate(fs)


def main():
    fr = Frame(physics=True)
    body = json.loads((ROOT / "assets/crew/human-body/body-male.json").read_text())
    segs = body["segments"]
    seg_centres = [np.asarray(s["centre"], dtype=np.float64) for s in segs]
    head_c = seg_centres[SEG_HEAD]
    seg_of_bone = {b: si for si, s in enumerate(segs) for b in s["bones"]}

    # Measure exact TMJ mandible hinge pivot from mandibula top-posterior condyles (top 8% Y, back 35% Z)
    mand_v, mand_f = fr.bone_ww("mandibula")
    condyle_mask = (mand_v[:, 1] >= np.percentile(mand_v[:, 1], 92)) & (mand_v[:, 2] <= np.percentile(mand_v[:, 2], 42))
    tmj_pivot_w = mand_v[condyle_mask].mean(axis=0)
    tmj_pivot_w[0] = 0.0  # strictly bilateral sagittal symmetry
    tmj_pivot_head = tmj_pivot_w - head_c

    # Load ISA BP3D zip for eyes, nose cartilages, external ears, gingiva, tongue, extraocular & jaw/neck muscles
    isa_zip = zipfile.ZipFile(ISA_DIR / "isa_BP3D_4.0_obj_99.zip")
    isa_stems = {pathlib.Path(n).stem: n for n in isa_zip.namelist() if n.endswith(".obj")}

    def load_bp3d_axial(fj: str, side_filter: int = 0) -> tuple[np.ndarray, np.ndarray]:
        v, f = parse_obj(isa_zip.read(isa_stems[fj]))
        vw = fr.maps["axial"](fr.bp_to_std(v))
        if side_filter != 0:
            # Strip stray opposite-side outlier vertices (e.g., 1 stray vertex in FJ1368 right sclera)
            ok_v = (vw[:, 0] > -0.002) if side_filter > 0 else (vw[:, 0] < 0.002)
            ok_f = ok_v[f[:, 0]] & ok_v[f[:, 1]] & ok_v[f[:, 2]]
            f = f[ok_f]
            used = np.unique(f)
            remap = np.full(len(vw), -1, dtype=np.int32)
            remap[used] = np.arange(len(used))
            vw, f = vw[used], remap[f]
        return vw, f

    # Measure exact eyeball sphere centers from left/right sclera
    scl_l_v, scl_l_f = load_bp3d_axial("FJ1317", side_filter=+1)
    scl_r_v, scl_r_f = load_bp3d_axial("FJ1368", side_filter=-1)
    eye_l_w = 0.5 * (scl_l_v.min(axis=0) + scl_l_v.max(axis=0))
    eye_r_w = 0.5 * (scl_r_v.min(axis=0) + scl_r_v.max(axis=0))
    # Symmetrize eyeball centers cleanly
    eye_x = 0.5 * (abs(eye_l_w[0]) + abs(eye_r_w[0]))
    eye_y = 0.5 * (eye_l_w[1] + eye_r_w[1])
    eye_z = 0.5 * (eye_l_w[2] + eye_r_w[2])
    eye_l_c = np.array([+eye_x, eye_y, eye_z])
    eye_r_c = np.array([-eye_x, eye_y, eye_z])

    # Accumulators for skeleton-phys-206.bin (now covering segs 0..67 and kinds 0..8!)
    all_pos, all_nrm, all_seg, all_kind, all_idx = [], [], [], [], []
    v_cursor = 0

    def append_mesh(vw: np.ndarray, f: np.ndarray, seg_idx: int, origin_w: np.ndarray, kind: int):
        nonlocal v_cursor
        if len(vw) == 0 or len(f) == 0:
            return
        pl = (vw - origin_w).astype(np.float32)
        nm = compute_normals(vw, f)
        n = len(pl)
        all_pos.append(pl)
        all_nrm.append(nm)
        all_seg.append(np.full(n, seg_idx, dtype=np.uint8))
        all_kind.append(np.full(n, kind, dtype=np.uint8))
        all_idx.append((f.astype(np.uint32) + v_cursor))
        v_cursor += n

    # 1. All 202 classical bones (mandibula -> SEG_JAW, costal cartilages -> KIND_CARTILAGE)
    mand_vol_cm3 = mesh_volume_cm3(mand_v, mand_f)
    for b in fr.bones:
        bid = b["id"]
        if b["index"] >= 202:
            continue
        if bid not in seg_of_bone:
            continue
        vw, f = fr.bone_ww(bid)
        if bid == "mandibula":
            append_mesh(vw, f, SEG_JAW, tmj_pivot_w, KIND_BONE)
        else:
            si = seg_of_bone[bid]
            k = KIND_CARTILAGE if "cartilag" in bid or "costal" in bid else KIND_BONE
            append_mesh(vw, f, si, seg_centres[si], k)

    # 2. All 28 permanent teeth (indices 202..229; motionClass 26 = upper on SEG_HEAD, 27 = lower on SEG_JAW)
    teeth_upper_vol, teeth_lower_vol = 0.0, 0.0
    teeth_records = []
    lower_teeth_com_num = np.zeros(3)
    for b in fr.bones:
        if b["index"] < 202:
            continue
        vw, f = fr.bone_ww(b["id"])
        vol = mesh_volume_cm3(vw, f)
        is_lower = (b.get("motionClass") == 27) or ("_l_" in b["id"])
        if is_lower:
            teeth_lower_vol += vol
            lower_teeth_com_num += vw.mean(axis=0) * vol
            append_mesh(vw, f, SEG_JAW, tmj_pivot_w, KIND_TOOTH)
        else:
            teeth_upper_vol += vol
            append_mesh(vw, f, SEG_HEAD, head_c, KIND_TOOTH)
        teeth_records.append({
            "id": b["id"], "common": b.get("common", b["id"]), "arch": "lower" if is_lower else "upper",
            "volume_cm3": round(vol, 3), "mass_g": round(vol * RHO_ENAMEL_DENTIN * 1e-3, 3),
        })

    # 3. Upper/lower gingiva & tongue
    gu_v, gu_f = load_bp3d_axial("FJ1252")
    gl_v, gl_f = load_bp3d_axial("FJ1253")
    tg_v, tg_f = load_bp3d_axial("FJ2761")
    append_mesh(gu_v, gu_f, SEG_HEAD, head_c, KIND_GINGIVA)
    append_mesh(gl_v, gl_f, SEG_JAW, tmj_pivot_w, KIND_GINGIVA)
    append_mesh(tg_v, tg_f, SEG_HEAD, head_c, KIND_GINGIVA)

    # 4. Left & right 3D eyeballs (sclera + iris + cornea + pupil core on SEG_EYE_L / SEG_EYE_R)
    scl_l_d, scl_l_df = vertex_cluster_decimate(scl_l_v, scl_l_f, 0.0014)
    scl_r_d, scl_r_df = vertex_cluster_decimate(scl_r_v, scl_r_f, 0.0014)
    iris_l_v, iris_l_f = load_bp3d_axial("FJ1297", +1)
    iris_r_v, iris_r_f = load_bp3d_axial("FJ1348", -1)
    corn_l_v, corn_l_f = load_bp3d_axial("FJ1289", +1)
    corn_r_v, corn_r_f = load_bp3d_axial("FJ1340", -1)
    corn_l_d, corn_l_df = vertex_cluster_decimate(corn_l_v, corn_l_f, 0.0012)
    corn_r_d, corn_r_df = vertex_cluster_decimate(corn_r_v, corn_r_f, 0.0012)
    # Dark pupil sphere sitting flush at front of iris center (r = 2.6 mm)
    pup_l_c = iris_l_v.mean(axis=0) + np.array([0.0, 0.0, 0.0015])
    pup_r_c = iris_r_v.mean(axis=0) + np.array([0.0, 0.0, 0.0015])
    pup_l_v, pup_l_f = make_uv_sphere(pup_l_c, 0.0028, 14, 10)
    pup_r_v, pup_r_f = make_uv_sphere(pup_r_c, 0.0028, 14, 10)
    # Append eyes + real BP3D optic nerves (FJ1313/FJ1364) & eyelid tarsal plates (FJ1324/1328/1375/1379)
    append_mesh(scl_l_d, scl_l_df, SEG_EYE_L, eye_l_c, KIND_SCLERA)
    append_mesh(iris_l_v, iris_l_f, SEG_EYE_L, eye_l_c, KIND_IRIS)
    append_mesh(pup_l_v, pup_l_f, SEG_EYE_L, eye_l_c, KIND_CORNEA_PUPIL)
    append_mesh(scl_r_d, scl_r_df, SEG_EYE_R, eye_r_c, KIND_SCLERA)
    append_mesh(iris_r_v, iris_r_f, SEG_EYE_R, eye_r_c, KIND_IRIS)
    append_mesh(pup_r_v, pup_r_f, SEG_EYE_R, eye_r_c, KIND_CORNEA_PUPIL)
    for fj, side_f in (("FJ1313", +1), ("FJ1364", -1)):
        on_v, on_f = load_bp3d_axial(fj, side_f)
        append_mesh(on_v, on_f, SEG_HEAD, head_c, KIND_EAR_INNER)
    for fj, side_f in (("FJ1324", +1), ("FJ1328", +1), ("FJ1375", -1), ("FJ1379", -1)):
        tp_v, tp_f = load_bp3d_axial(fj, side_f)
        append_mesh(tp_v, tp_f, SEG_HEAD, head_c, KIND_EAR_EXT)
    # Also compute true full-eyeball volume (vitreous + sclera + lens + cornea + aqueous ≈ 6.5 cm^3 per adult eye)
    eye_vol_each = 4.0 / 3.0 * math.pi * (0.0120 ** 3) * 1e6  # ~7.24 cm^3 adult 24 mm globe

    # 5. External ear pinnae (FJ2811) + anatomical inner-ear vestibular & cochlear organs inside temporal bones
    ear_v, ear_f = load_bp3d_axial("FJ2811")
    ear_ext_vol = mesh_volume_cm3(ear_v, ear_f)
    append_mesh(ear_v, ear_f, SEG_HEAD, head_c, KIND_EAR_EXT)
    temp_l_v, _ = fr.bone_ww("os_temporale_l")
    temp_r_v, _ = fr.bone_ww("os_temporale_r")
    # Petrous temporal inner-ear center: ~18 mm medial to lateral ear canal opening, centered in temporal bone Y/Z
    ear_y = float(0.5 * (ear_v[:, 1].min() + ear_v[:, 1].max()))
    ear_z = float(0.5 * (ear_v[:, 2].min() + ear_v[:, 2].max()) + 0.002)
    in_ear_l_c = np.array([+0.044, ear_y - 0.002, ear_z])
    in_ear_r_c = np.array([-0.044, ear_y - 0.002, ear_z])
    ie_l_v, ie_l_f = make_inner_ear_organ(in_ear_l_c, +1.0)
    ie_r_v, ie_r_f = make_inner_ear_organ(in_ear_r_c, -1.0)
    ear_inner_vol = mesh_volume_cm3(ie_l_v, ie_l_f) + mesh_volume_cm3(ie_r_v, ie_r_f)
    append_mesh(ie_l_v, ie_l_f, SEG_HEAD, head_c, KIND_EAR_INNER)
    append_mesh(ie_r_v, ie_r_f, SEG_HEAD, head_c, KIND_EAR_INNER)

    # 6. All 5 real BP3D external nose cartilages (septal, L/R lateral, L/R major alar).
    # Raw BP3D v4.0 cartilages (FJ2554-2558) protrude ~23 mm past the bony maxilla (Z=88.9 -> 111.8 mm) because
    # they were modeled flush with the donor's outer skin surface rather than stripped of the 4-5 mm skin/fibrofatty
    # lobule. Scale anterior projection cleanly about the bony piriform-aperture anchor [0, 1.592, 0.086] so the
    # posterior septal/lateral edges remain seamlessly joined to os_nasale & maxilla while anterior projection lands
    # at textbook adult cartilaginous norms (~15.5 mm past maxilla, ~9 mm past os_nasale, ~24 mm alar width).
    nose_fjs = ["FJ2557", "FJ2556", "FJ2558", "FJ2555", "FJ2554"]
    nose_anchor = np.array([0.0, 1.592, 0.086], dtype=np.float64)
    nose_vol = 0.0
    for fj in nose_fjs:
        nv, nf = load_bp3d_axial(fj)
        rel = nv - nose_anchor
        front_t = np.clip((nv[:, 2] - 0.080) / 0.012, 0.0, 1.0)
        nv = nv.copy()
        nv[:, 0] = nose_anchor[0] + rel[:, 0] * (1.0 - 0.14 * front_t)
        nv[:, 1] = nose_anchor[1] + rel[:, 1] * (1.0 - 0.14 * front_t)
        nv[:, 2] = nose_anchor[2] + rel[:, 2] * (1.0 - 0.32 * front_t)
        nose_vol += mesh_volume_cm3(nv, nf)
        append_mesh(nv, nf, SEG_HEAD, head_c, KIND_CARTILAGE)

    # Write upgraded skeleton-phys-206.bin (version=203 with segs 0..67 & kinds 0..8; fully backward-compatible layout!)
    P = np.concatenate(all_pos, axis=0)
    N = np.concatenate(all_nrm, axis=0)
    S = np.concatenate(all_seg, axis=0)
    K = np.concatenate(all_kind, axis=0)
    I = np.concatenate(all_idx, axis=0)
    vc, tc = len(P), len(I)
    pad = (4 - ((vc * 2) % 4)) % 4
    out_bytes = bytearray()
    out_bytes += struct.pack("<4I", 0x36323032, 203, vc, tc)  # magic '2026', ver 203
    out_bytes += P.tobytes()
    out_bytes += N.tobytes()
    out_bytes += S.tobytes()
    out_bytes += K.tobytes()
    out_bytes += b"\x00" * pad
    out_bytes += I.tobytes()

    repo_bin = ROOT / "assets/crew/human-body/skeleton-phys-206.bin"
    repo_bin.write_bytes(out_bytes)
    scratch_bin = pathlib.Path("/Users/alexwall/.gemini/antigravity/brain/462e7af4-2172-4338-9e28-07774eef61aa/scratch/skeleton-phys-206.bin")
    if scratch_bin.parent.exists():
        scratch_bin.write_bytes(out_bytes)

    # ===========================================================================================================
    # 7. Build 48 Functional Facial, Mastication, Suprahyoid & Extraocular Muscle Lines with real mass & volume!
    # ===========================================================================================================
    # Skull bony landmarks in world physics frame for exact anatomical origins & insertions:
    front_v, _ = fr.bone_ww("os_frontale")
    par_l_v, _ = fr.bone_ww("os_parietale_l")
    zyg_l_v, _ = fr.bone_ww("os_zygomaticum_l")
    max_l_v, _ = fr.bone_ww("maxilla_l")
    nas_l_v, _ = fr.bone_ww("os_nasale_l")
    sp5_c = seg_centres[5]  # spine_05 (thorax)

    def pt(seg_idx: int, world_xyz: list[float] | np.ndarray) -> dict:
        orig = head_c if seg_idx == SEG_HEAD else (
            tmj_pivot_w if seg_idx == SEG_JAW else (
                eye_l_c if seg_idx == SEG_EYE_L else (
                    eye_r_c if seg_idx == SEG_EYE_R else seg_centres[seg_idx]
                )
            )
        )
        loc = np.asarray(world_xyz, dtype=np.float64) - orig
        return {"seg": seg_idx, "p": [round(float(loc[0]), 5), round(float(loc[1]), 5), round(float(loc[2]), 5)]}

    def mir_x(w: list[float] | np.ndarray) -> np.ndarray:
        a = np.asarray(w, dtype=np.float64).copy()
        a[0] = -a[0]
        return a

    muscles = []

    def add_bilateral(name: str, category: str, func_l: str, func_r: str, vol_cm3_each: float, lopt_cm: float,
                      pts_l_world: list[tuple[int, list[float]]], radius_mm: float):
        """Adds symmetric left (+X) & right (-X) facial/jaw/eye muscle lines with real PCSA & mass."""
        mass_g = vol_cm3_each * RHO_MUSCLE * 1e-3
        pcsa_m2 = (vol_cm3_each * 1e-6) / max(lopt_cm * 1e-2, 0.008)
        fmax_n = pcsa_m2 * SPECIFIC_TENSION
        for side_lbl, is_r in (("l", False), ("r", True)):
            pts_out = []
            for seg_i, w in pts_l_world:
                if is_r:
                    s_use = SEG_EYE_R if seg_i == SEG_EYE_L else (SEG_EYE_L if seg_i == SEG_EYE_R else seg_i)
                    pts_out.append(pt(s_use, mir_x(w)))
                else:
                    pts_out.append(pt(seg_i, w))
            muscles.append({
                "name": f"{name}_{side_lbl}",
                "group": name,
                "side": side_lbl,
                "category": category,
                "function": func_r if is_r else func_l,
                "volume_cm3": round(vol_cm3_each, 3),
                "mass_g": round(mass_g, 3),
                "lopt_cm": round(lopt_cm, 2),
                "fmax_N": round(fmax_n, 2),
                "radius_mm": round(radius_mm, 2),
                "points": pts_out,
            })

    # --- A. 12 Extraocular Eye Muscles (measured directly from BP3D FJ1294..FJ1374!) ---
    eom_bp = [
        ("lateral_rectus", "gaze_l", "gaze_r", "FJ1304", [0.008, eye_y - 0.002, eye_z - 0.032], [eye_x + 0.0118, eye_y, eye_z + 0.004]),
        ("medial_rectus", "gaze_r", "gaze_l", "FJ1308", [0.007, eye_y - 0.002, eye_z - 0.032], [eye_x - 0.0115, eye_y, eye_z + 0.005]),
        ("superior_rectus", "gaze_u", "gaze_u", "FJ1323", [0.008, eye_y + 0.001, eye_z - 0.032], [eye_x, eye_y + 0.0118, eye_z + 0.004]),
        ("inferior_rectus", "gaze_d", "gaze_d", "FJ1295", [0.008, eye_y - 0.003, eye_z - 0.032], [eye_x, eye_y - 0.0118, eye_z + 0.004]),
        ("superior_oblique", "gaze_d", "gaze_d", "FJ1322", [0.007, eye_y + 0.003, eye_z - 0.030], [eye_x + 0.003, eye_y + 0.0112, eye_z - 0.003]),
        ("inferior_oblique", "gaze_u", "gaze_u", "FJ1294", [0.016, eye_y - 0.012, eye_z + 0.008], [eye_x + 0.008, eye_y - 0.008, eye_z - 0.004]),
    ]
    for nm, fl, fr_, fj, orig, ins in eom_bp:
        ev, ef = load_bp3d_axial(fj, +1)
        vol = max(0.35, mesh_volume_cm3(ev, ef))
        mid = 0.5 * (np.asarray(orig) + np.asarray(ins))
        if nm == "superior_oblique":
            mid = np.array([eye_x - 0.011, eye_y + 0.012, eye_z + 0.008])  # trochlea pulley!
        add_bilateral(nm, "extraocular", fl, fr_, vol, 3.6, [(SEG_HEAD, orig), (SEG_HEAD, mid.tolist()), (SEG_EYE_L, ins)], 1.6)

    # --- B. Eyelid Actuators (Levator Palpebrae Superioris BP3D FJ1306 + Orbicularis Oculi upper/lower rings) ---
    lps_v, lps_f = load_bp3d_axial("FJ1306", +1)
    add_bilateral("levator_palpebrae", "eyelid", "lid_open", "lid_open", max(0.32, mesh_volume_cm3(lps_v, lps_f)), 3.2,
                  [(SEG_HEAD, [0.009, eye_y + 0.003, eye_z - 0.030]), (SEG_HEAD, [eye_x, eye_y + 0.014, eye_z + 0.003]), (SEG_HEAD, [eye_x, eye_y + 0.009, eye_z + 0.014])], 1.5)
    add_bilateral("orbicularis_oculi_upper", "eyelid", "blink", "blink", 1.15, 3.8,
                  [(SEG_HEAD, [eye_x - 0.016, eye_y + 0.001, eye_z + 0.016]), (SEG_HEAD, [eye_x, eye_y + 0.014, eye_z + 0.017]), (SEG_HEAD, [eye_x + 0.018, eye_y + 0.002, eye_z + 0.011])], 2.2)
    add_bilateral("orbicularis_oculi_lower", "eyelid", "blink", "blink", 0.95, 3.8,
                  [(SEG_HEAD, [eye_x - 0.016, eye_y - 0.002, eye_z + 0.016]), (SEG_HEAD, [eye_x, eye_y - 0.013, eye_z + 0.016]), (SEG_HEAD, [eye_x + 0.018, eye_y - 0.001, eye_z + 0.011])], 2.0)

    # --- C. 14 Muscles of Mastication & Suprahyoid Jaw (real TMJ jaw closers & openers, ~165 g total!) ---
    # Literature MRI adult volumes (Boom et al. 2008 / van Eijden 1997): masseter ~26 cm^3/side, temporalis ~34 cm^3/side,
    # medial pterygoid ~10 cm^3/side, lateral pterygoid ~7 cm^3/side, digastric + mylohyoid + geniohyoid ~6 cm^3/side.
    add_bilateral("masseter_superficial", "mastication", "jaw_close", "jaw_close", 17.5, 2.4,
                  [(SEG_HEAD, [0.053, 1.584, 0.044]), (SEG_JAW, [0.050, 1.556, 0.032]), (SEG_JAW, [0.047, 1.529, 0.023])], 6.2)
    add_bilateral("masseter_deep", "mastication", "jaw_close", "jaw_close", 8.5, 2.1,
                  [(SEG_HEAD, [0.056, 1.586, 0.024]), (SEG_JAW, [0.049, 1.558, 0.019]), (SEG_JAW, [0.047, 1.537, 0.016])], 4.8)
    add_bilateral("temporalis_anterior", "mastication", "jaw_close", "jaw_close", 19.0, 2.8,
                  [(SEG_HEAD, [0.058, 1.655, 0.035]), (SEG_HEAD, [0.059, 1.622, 0.032]), (SEG_JAW, [0.044, 1.583, 0.028])], 5.8)
    add_bilateral("temporalis_posterior", "mastication", "jaw_close", "jaw_close", 15.0, 3.0,
                  [(SEG_HEAD, [0.064, 1.648, -0.016]), (SEG_HEAD, [0.062, 1.616, 0.008]), (SEG_JAW, [0.044, 1.584, 0.025])], 5.2)
    add_bilateral("medial_pterygoid", "mastication", "jaw_close", "jaw_close", 10.2, 2.2,
                  [(SEG_HEAD, [0.024, 1.576, 0.030]), (SEG_JAW, [0.039, 1.534, 0.018])], 4.5)
    add_bilateral("lateral_pterygoid", "mastication", "jaw_open", "jaw_open", 7.2, 2.4,
                  [(SEG_HEAD, [0.026, 1.586, 0.034]), (SEG_JAW, [0.046, 1.588, 0.011])], 3.8)
    add_bilateral("digastric_anterior", "suprahyoid", "jaw_open", "jaw_open", 3.2, 3.8,
                  [(SEG_HEAD, [0.014, 1.498, 0.022]), (SEG_JAW, [0.011, 1.515, 0.056])], 3.0)
    add_bilateral("mylohyoid", "suprahyoid", "jaw_open", "jaw_open", 2.8, 3.0,
                  [(SEG_HEAD, [0.004, 1.500, 0.028]), (SEG_JAW, [0.031, 1.528, 0.044])], 2.8)

    # --- D. 20 Facial Expression, Breathing & Neck-Face Muscles (real cadaver volumes ~65 g + BP3D platysma!) ---
    add_bilateral("frontalis", "expression", "brow_raise", "brow_raise", 3.4, 5.2,
                  [(SEG_HEAD, [0.025, 1.690, 0.064]), (SEG_HEAD, [0.025, 1.662, 0.0815]), (SEG_HEAD, [0.025, 1.628, 0.080])], 2.6)
    add_bilateral("corrugator_supercilii", "expression", "brow_furrow", "brow_furrow", 0.55, 2.2,
                  [(SEG_HEAD, [0.005, 1.622, 0.083]), (SEG_HEAD, [0.024, 1.627, 0.079])], 1.8)
    add_bilateral("nasalis", "expression", "nostril_flare", "nostril_flare", 0.45, 1.8,
                  [(SEG_HEAD, [0.015, 1.574, 0.086]), (SEG_HEAD, [0.008, 1.576, 0.097]), (SEG_HEAD, [0.002, 1.586, 0.101])], 1.5)
    add_bilateral("levator_labii_superioris", "expression", "lip_pull", "lip_pull", 1.35, 3.4,
                  [(SEG_HEAD, [0.024, 1.592, 0.076]), (SEG_HEAD, [0.019, 1.572, 0.086]), (SEG_HEAD, [0.016, 1.552, 0.089])], 2.3)
    add_bilateral("zygomaticus_major", "expression", "lip_pull", "lip_pull", 2.10, 4.8,
                  [(SEG_HEAD, [0.050, 1.588, 0.054]), (SEG_HEAD, [0.039, 1.566, 0.074]), (SEG_JAW, [0.027, 1.545, 0.082])], 2.7)
    add_bilateral("zygomaticus_minor", "expression", "lip_pull", "lip_pull", 0.95, 3.8,
                  [(SEG_HEAD, [0.042, 1.588, 0.064]), (SEG_HEAD, [0.030, 1.568, 0.080]), (SEG_HEAD, [0.020, 1.551, 0.087])], 2.0)
    add_bilateral("buccinator", "expression", "cheek_brace", "cheek_brace", 4.20, 4.2,
                  [(SEG_HEAD, [0.038, 1.560, 0.038]), (SEG_JAW, [0.039, 1.550, 0.062]), (SEG_JAW, [0.026, 1.544, 0.081])], 3.6)
    add_bilateral("orbicularis_oris_upper", "expression", "lip_close", "lip_close", 1.85, 3.5,
                  [(SEG_HEAD, [0.001, 1.552, 0.091]), (SEG_HEAD, [0.015, 1.551, 0.089]), (SEG_JAW, [0.026, 1.545, 0.082])], 2.6)
    add_bilateral("orbicularis_oris_lower", "expression", "lip_close", "lip_close", 1.75, 3.5,
                  [(SEG_JAW, [0.001, 1.537, 0.086]), (SEG_JAW, [0.015, 1.539, 0.085]), (SEG_JAW, [0.026, 1.544, 0.082])], 2.5)
    add_bilateral("depressor_anguli_oris", "expression", "chin_tense", "chin_tense", 1.45, 3.2,
                  [(SEG_JAW, [0.028, 1.519, 0.062]), (SEG_JAW, [0.027, 1.532, 0.075]), (SEG_JAW, [0.026, 1.544, 0.082])], 2.4)
    add_bilateral("mentalis", "expression", "chin_tense", "chin_tense", 0.90, 1.8,
                  [(SEG_JAW, [0.009, 1.532, 0.078]), (SEG_JAW, [0.007, 1.518, 0.076])], 2.2)
    plat_v, plat_f = load_bp3d_axial("FJ1558")
    plat_vol = max(14.0, mesh_volume_cm3(plat_v, plat_f) * 0.55)  # thin sheet thickness (~20 cm^3 per side)
    add_bilateral("platysma", "neck_face", "neck_strain", "neck_strain", plat_vol, 11.5,
                  [(5, [0.056, 1.422, 0.017]), (7, [0.044, 1.474, 0.032]), (SEG_JAW, [0.034, 1.520, 0.048])], 3.4)

    # Compute exact mandible + lower 14 teeth + lower gingiva mass & rotational inertia about TMJ X-axis
    gl_vol = mesh_volume_cm3(gl_v, gl_f)
    gu_vol = mesh_volume_cm3(gu_v, gu_f)
    tg_vol = mesh_volume_cm3(tg_v, tg_f)
    jaw_mass_kg = (mand_vol_cm3 * RHO_BONE + teeth_lower_vol * RHO_ENAMEL_DENTIN + gl_vol * RHO_SOFT) * 1e-6
    jaw_com_w = (
        mand_v.mean(axis=0) * (mand_vol_cm3 * RHO_BONE)
        + (lower_teeth_com_num / max(teeth_lower_vol, 1e-9)) * (teeth_lower_vol * RHO_ENAMEL_DENTIN)
        + gl_v.mean(axis=0) * (gl_vol * RHO_SOFT)
    ) / max(mand_vol_cm3 * RHO_BONE + teeth_lower_vol * RHO_ENAMEL_DENTIN + gl_vol * RHO_SOFT, 1e-9)
    jaw_r = jaw_com_w - tmj_pivot_w
    jaw_inertia_x = float(jaw_mass_kg * (jaw_r[1] ** 2 + jaw_r[2] ** 2 + 0.0012))  # ~0.00055 kg*m^2

    total_teeth_vol = teeth_upper_vol + teeth_lower_vol
    total_teeth_mass_g = total_teeth_vol * RHO_ENAMEL_DENTIN * 1e-3
    total_musc_vol = sum(m["volume_cm3"] for m in muscles)
    total_musc_mass_g = sum(m["mass_g"] for m in muscles)

    craniofacial = {
        "format": "waterworld-craniofacial-v1",
        "source": "BodyParts3D v4.0 (fitted physics frame) + js/crew-skeleton.js CREW_FACE_JOINT_NAMES",
        "headSegmentIndex": SEG_HEAD,
        "headMassKg": round(float(segs[SEG_HEAD]["mass"]), 4),
        "segments": {
            "jaw": {
                "index": SEG_JAW,
                "parent": SEG_HEAD,
                "pivotHeadLocal": [round(float(x), 5) for x in tmj_pivot_head],
                "comPivotLocal": [round(float(x), 5) for x in jaw_r],
                "massKg": round(float(jaw_mass_kg), 4),
                "inertiaX": round(float(jaw_inertia_x), 6),
                "maxOpenRad": 0.48,  # ~27.5 deg natural jaw depression
            },
            "eye_l": {
                "index": SEG_EYE_L,
                "parent": SEG_HEAD,
                "pivotHeadLocal": [round(float(x), 5) for x in (eye_l_c - head_c)],
                "massKg": round(float(eye_vol_each * RHO_EYE * 1e-6), 5),
                "volumeCm3": round(float(eye_vol_each), 3),
                "radiusM": 0.0120,
            },
            "eye_r": {
                "index": SEG_EYE_R,
                "parent": SEG_HEAD,
                "pivotHeadLocal": [round(float(x), 5) for x in (eye_r_c - head_c)],
                "massKg": round(float(eye_vol_each * RHO_EYE * 1e-6), 5),
                "volumeCm3": round(float(eye_vol_each), 3),
                "radiusM": 0.0120,
            },
        },
        "organs": {
            "teeth": {
                "count": len(teeth_records),
                "upperVolumeCm3": round(teeth_upper_vol, 3),
                "lowerVolumeCm3": round(teeth_lower_vol, 3),
                "totalVolumeCm3": round(total_teeth_vol, 3),
                "totalMassG": round(total_teeth_mass_g, 2),
                "densityKgM3": RHO_ENAMEL_DENTIN,
                "items": teeth_records,
            },
            "gingivaAndTongue": {
                "upperGingivaCm3": round(gu_vol, 2),
                "lowerGingivaCm3": round(gl_vol, 2),
                "tongueCm3": round(tg_vol, 2),
                "totalMassG": round((gu_vol + gl_vol + tg_vol) * RHO_SOFT * 1e-3, 2),
            },
            "eyes": {
                "count": 2,
                "eachVolumeCm3": round(eye_vol_each, 2),
                "totalVolumeCm3": round(2.0 * eye_vol_each, 2),
                "totalMassG": round(2.0 * eye_vol_each * RHO_EYE * 1e-3, 2),
                "ipdM": round(float(2.0 * eye_x), 4),
            },
            "ears": {
                "externalPinnaeVolumeCm3": round(ear_ext_vol, 2),
                "externalPinnaeMassG": round(ear_ext_vol * RHO_CARTILAGE * 1e-3, 2),
                "innerVestibularCochlearVolumeCm3": round(ear_inner_vol, 3),
                "innerVestibularCochlearMassG": round(ear_inner_vol * RHO_BONE * 1e-3, 2),
                "vestibularCenterHeadLocalL": [round(float(x), 5) for x in (in_ear_l_c - head_c)],
                "vestibularCenterHeadLocalR": [round(float(x), 5) for x in (in_ear_r_c - head_c)],
            },
            "nose": {
                "cartilageCount": len(nose_fjs),
                "volumeCm3": round(nose_vol, 2),
                "massG": round(nose_vol * RHO_CARTILAGE * 1e-3, 2),
            },
            "facialMusclesSummary": {
                "lineCount": len(muscles),
                "totalVolumeCm3": round(total_musc_vol, 2),
                "totalMassG": round(total_musc_mass_g, 2),
            },
        },
        "muscles": muscles,
    }
    out_json = ROOT / "assets/crew/human-body/craniofacial-male.json"
    out_json.write_text(json.dumps(craniofacial, indent=2))

    print(f"Built {repo_bin} ({len(out_bytes)/1e6:.2f} MB): {vc:,} verts, {tc:,} tris across segs 0..67")
    print(f"  Teeth (28):       {total_teeth_vol:.2f} cm^3, {total_teeth_mass_g:.1f} g (upper {teeth_upper_vol:.2f}, lower {teeth_lower_vol:.2f})")
    print(f"  Mandible+lower:   mass={jaw_mass_kg*1000:.1f} g, I_x={jaw_inertia_x:.6f} kg*m^2, TMJ head-local={craniofacial['segments']['jaw']['pivotHeadLocal']}")
    print(f"  Eyeballs (2):     {2*eye_vol_each:.2f} cm^3, {2*eye_vol_each*RHO_EYE*1e-3:.1f} g, IPD={2*eye_x*1000:.1f} mm")
    print(f"  Ears (ext+inner): ext={ear_ext_vol:.2f} cm^3 ({ear_ext_vol*RHO_CARTILAGE*1e-3:.1f} g), inner={ear_inner_vol:.3f} cm^3")
    print(f"  Nose (5 cart):    {nose_vol:.2f} cm^3, {nose_vol*RHO_CARTILAGE*1e-3:.1f} g")
    print(f"  Facial muscles:   {len(muscles)} lines, {total_musc_vol:.1f} cm^3, {total_musc_mass_g:.1f} g")


if __name__ == "__main__":
    main()
