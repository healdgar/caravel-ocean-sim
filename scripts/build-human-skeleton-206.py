#!/usr/bin/env python3
# Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
"""Extracts all 202 macroscopic individual medical MRI bones (+ 14 anterior costal cartilages)
from CC BY 4.0 BodyParts3D v4.0, rigidly articulates them into Waterworld's canonical
T-pose bind frame matching CREW_REST_MALE_PLACES (nested anatomically inside assets/crew/sailor.glb),
decimates cleanly in Blender, and outputs:
  - .tripo/skeleton-206/skeleton-206.bin   (compact source mesh with exact per-bone rigid skinning 0..201)
  - .tripo/skeleton-206/skeleton-206.json  (per-bone rest pivots, axes, bounding spheres, FMA provenance)
  - assets/crew/skeleton-continuum/bone-albedo.jpg
  - assets/crew/skeleton-continuum/bone-detail.webp (OpenGL tangent normal RGB + calibrated cortical roughness A)

Attribution:
  BodyParts3D, (c) The Database Center for Life Science, licensed under CC BY 4.0.
  Mitsuhashi N et al., Nucleic Acids Res. 2009;37:D782-D785.

Run:
  python3 scripts/build-human-skeleton-206.py
"""
from __future__ import annotations

import json
import math
import os
import pathlib
import struct
import subprocess
import sys
import tempfile
import zipfile

ROOT = pathlib.Path(__file__).resolve().parent.parent
BP3D_CACHE = pathlib.Path(os.environ.get("BP3D_CACHE", "/Users/alexwall/dev/forestmodeler/.cache/bodyparts3d"))
BONE_TEX_SRC = pathlib.Path(os.environ.get("BONE_TEX_SRC", "/Users/alexwall/dev/forestmodeler/assets/human/textures"))
OUT_CACHE = ROOT / ".tripo" / "skeleton-206"
OUT_CONTINUUM = ROOT / "assets" / "crew" / "skeleton-continuum"
BLENDER_BIN = os.environ.get("BLENDER_BIN", "/Applications/Blender.app/Contents/MacOS/Blender")


def load_js_manifest() -> dict:
    """Reads js/human-skeleton-206.js + js/crew-skeleton.js directly via Node as single source of truth."""
    script = """
    import { HUMAN_SKELETON_BONES, HUMAN_SKELETON_PIECES, HUMAN_BONE_COUNT } from './js/human-skeleton-206.js';
    import { CREW_REST_MALE_PLACES, CREW_REST_FEMALE_PLACES, CREW_SLOT } from './js/crew-skeleton.js';
    console.log(JSON.stringify({
      bones: HUMAN_SKELETON_BONES,
      pieces: HUMAN_SKELETON_PIECES,
      count: HUMAN_BONE_COUNT,
      maleRest: CREW_REST_MALE_PLACES,
      femaleRest: CREW_REST_FEMALE_PLACES,
      crewSlot: CREW_SLOT,
    }));
    """
    out = subprocess.check_output(["node", "--input-type=module", "-e", script], cwd=str(ROOT), text=True)
    return json.loads(out)


def prepare_bone_pbr_textures() -> None:
    """Packages Nano Banana 3 cortical-bone PBR maps into compact runtime JPG + WebP."""
    import numpy as np
    from PIL import Image

    OUT_CONTINUUM.mkdir(parents=True, exist_ok=True)
    albedo_p = BONE_TEX_SRC / "cortical_bone_albedo.png"
    normal_p = BONE_TEX_SRC / "cortical_bone_normal.png"
    rough_p = BONE_TEX_SRC / "cortical_bone_roughness.png"
    ao_p = BONE_TEX_SRC / "cortical_bone_ao.png"

    size = 1024
    alb = np.asarray(Image.open(albedo_p).convert("RGB").resize((size, size), Image.Resampling.LANCZOS), dtype=np.float32) / 255.0
    nrm = np.asarray(Image.open(normal_p).convert("RGB").resize((size, size), Image.Resampling.LANCZOS), dtype=np.float32) / 255.0
    rgh = np.asarray(Image.open(rough_p).convert("L").resize((size, size), Image.Resampling.LANCZOS), dtype=np.float32) / 255.0
    ao = np.asarray(Image.open(ao_p).convert("L").resize((size, size), Image.Resampling.LANCZOS), dtype=np.float32) / 255.0

    # Bake subtle micro-pore AO into warm ivory cortical bone albedo so close-ups look naturally tactile (never chalk white)
    alb_baked = np.clip(alb * (0.86 + 0.14 * ao[..., None]), 0.0, 1.0)
    Image.fromarray(np.clip(np.round(alb_baked * 255.0), 0, 255).astype(np.uint8), mode="RGB").save(
        OUT_CONTINUUM / "bone-albedo.jpg", format="JPEG", quality=92, optimize=True
    )

    # Renormalize OpenGL tangent-space normal + pack physically calibrated dry/satin cortical bone roughness (0.50..0.76)
    nx = nrm[..., 0] * 2.0 - 1.0
    ny = nrm[..., 1] * 2.0 - 1.0
    nz = np.maximum(nrm[..., 2] * 2.0 - 1.0, 0.35)
    nlen = np.sqrt(nx * nx + ny * ny + nz * nz)
    nx /= np.maximum(nlen, 1e-6)
    ny /= np.maximum(nlen, 1e-6)
    nz = np.maximum(nz / np.maximum(nlen, 1e-6), 0.35)
    rough_cal = np.clip(0.50 + 0.26 * rgh, 0.46, 0.80)

    det = np.zeros((size, size, 4), dtype=np.uint8)
    det[..., 0] = np.clip(np.round((nx * 0.5 + 0.5) * 255.0), 0, 255).astype(np.uint8)
    det[..., 1] = np.clip(np.round((ny * 0.5 + 0.5) * 255.0), 0, 255).astype(np.uint8)
    det[..., 2] = np.clip(np.round((nz * 0.5 + 0.5) * 255.0), 128, 255).astype(np.uint8)
    det[..., 3] = np.clip(np.round(rough_cal * 255.0), 0, 255).astype(np.uint8)
    Image.fromarray(det, mode="RGBA").save(
        OUT_CONTINUUM / "bone-detail.webp", format="WEBP", lossless=False, quality=92, method=5
    )
    print(f"[phase1] Wrote cortical bone PBR textures to {OUT_CONTINUUM} (rough med={float(np.median(rough_cal)):.3f})")


def parse_obj_bytes(data: bytes):
    import numpy as np

    verts = []
    faces = []
    for line in data.decode("utf-8", errors="ignore").splitlines():
        if line.startswith("v "):
            p = line.split()
            verts.append((float(p[1]), float(p[2]), float(p[3])))
        elif line.startswith("f "):
            toks = line.split()[1:]
            idx = [int(t.split("/")[0]) - 1 for t in toks]
            for k in range(1, len(idx) - 1):
                faces.append((idx[0], idx[k], idx[k + 1]))
    if not verts or not faces:
        return np.zeros((0, 3), dtype=np.float64), np.zeros((0, 3), dtype=np.int32)
    return np.asarray(verts, dtype=np.float64), np.asarray(faces, dtype=np.int32)


def make_ortho_basis(axis_main, hint_vec):
    """Returns right-handed 3x3 column basis [e0, e1, e2] where e0 = unit(axis_main), e1 orthogonalized toward hint."""
    import numpy as np

    e0 = np.asarray(axis_main, dtype=np.float64)
    e0 /= max(np.linalg.norm(e0), 1e-9)
    h = np.asarray(hint_vec, dtype=np.float64)
    h = h - e0 * np.dot(h, e0)
    if np.linalg.norm(h) < 1e-6:
        h = np.array([0.0, 0.0, 1.0]) if abs(e0[2]) < 0.9 else np.array([0.0, 1.0, 0.0])
        h = h - e0 * np.dot(h, e0)
    e1 = h / np.linalg.norm(h)
    e2 = np.cross(e0, e1)
    e2 /= max(np.linalg.norm(e2), 1e-9)
    return np.column_stack([e0, e1, e2])


def segment_rigid_map(src_a, src_b, src_hint, dst_a, dst_b, dst_hint, scale_len=1.0, radial_scale=1.0):
    """Rigid orientation + optional physiological length/radial scale mapping segment (src_a->src_b) onto (dst_a->dst_b)."""
    import numpy as np

    sa, sb = np.asarray(src_a, dtype=np.float64), np.asarray(src_b, dtype=np.float64)
    da, db = np.asarray(dst_a, dtype=np.float64), np.asarray(dst_b, dtype=np.float64)
    bs = make_ortho_basis(sb - sa, src_hint)
    bd = make_ortho_basis(db - da, dst_hint)
    S = np.diag([scale_len, radial_scale, radial_scale])
    M = bd @ S @ bs.T  # 3x3

    def apply(pts):
        return (pts - sa) @ M.T + da

    return apply, M


def phase2_blender_build(spec_path: pathlib.Path) -> None:
    import bmesh
    import bpy
    import numpy as np

    spec = json.loads(spec_path.read_text(encoding="utf-8"))
    bones = spec["bones"]
    male_rest = np.asarray(spec["maleRest"], dtype=np.float64)
    slot = spec["crewSlot"]

    zip_path = BP3D_CACHE / "partof_BP3D_4.0_obj_99.zip"
    elem_path = BP3D_CACHE / "partof_element_parts.txt"
    zf = zipfile.ZipFile(zip_path)
    zip_stems = {pathlib.Path(n).stem: n for n in zf.namelist() if n.endswith(".obj")}
    fma_to_elems: dict[str, list[str]] = {}
    for line in elem_path.read_text().splitlines()[1:]:
        cols = line.split("\t")
        if len(cols) >= 3 and cols[2].strip() in zip_stems:
            fma_to_elems.setdefault(cols[0].strip(), []).append(cols[2].strip())

    teeth_dir = BP3D_CACHE / "teeth_obj"
    # 1. Load raw BodyParts3D OBJs for all 202 bones (+ 14 anterior costal cartilages) + 28 permanent teeth (FJ1254..FJ1281)
    raw_meshes: dict[str, tuple[np.ndarray, np.ndarray]] = {}
    all_z_min = float("inf")
    all_z_max = float("-inf")
    sacrum_xy = np.zeros(2, dtype=np.float64)

    for b in bones:
        bid = b["id"]
        # Split sacrum & coccyx cleanly from FMA16202 (avoid double faces!)
        fmas = list(b["fmaIds"]) + list(b["extraFma"])
        elems = []
        seen = set()
        for fma in fmas:
            if fma.startswith("FJ") and (teeth_dir / f"{fma}.obj").exists():
                if fma not in seen:
                    seen.add(fma)
                    elems.append(fma)
                continue
            for e in fma_to_elems.get(fma, ()):
                if e not in seen:
                    seen.add(e)
                    elems.append(e)
        v_list, f_list = [], []
        v_off = 0
        for e in elems:
            if e in zip_stems:
                raw_bytes = zf.read(zip_stems[e])
            elif (teeth_dir / f"{e}.obj").exists():
                raw_bytes = (teeth_dir / f"{e}.obj").read_bytes()
            else:
                continue
            vs, fs = parse_obj_bytes(raw_bytes)
            if len(vs) == 0:
                continue
            v_list.append(vs)
            f_list.append(fs + v_off)
            v_off += len(vs)
        if not v_list:
            raise RuntimeError(f"Missing BodyParts3D mesh for bone {bid} ({fmas})")
        vs = np.concatenate(v_list, axis=0)
        fs = np.concatenate(f_list, axis=0)
        if bid in ("sacrum", "coccyx"):
            z0, z1 = float(vs[:, 2].min()), float(vs[:, 2].max())
            cut = z0 + (z1 - z0) * 0.24
            f_z = vs[fs, 2].mean(axis=1)
            keep_f = (f_z >= cut) if bid == "sacrum" else (f_z < cut)
            sub_f = fs[keep_f]
            used = np.unique(sub_f)
            remap = np.full(len(vs), -1, dtype=np.int32)
            remap[used] = np.arange(len(used), dtype=np.int32)
            vs = vs[used]
            fs = remap[sub_f]
        all_z_min = min(all_z_min, float(vs[:, 2].min()))
        all_z_max = max(all_z_max, float(vs[:, 2].max()))
        if bid == "sacrum":
            sacrum_xy = np.array([float(vs[:, 0].mean()), float(vs[:, 1].mean())])
        raw_meshes[bid] = (vs, fs)

    # 2. Convert BP3D mm -> Waterworld Y-up metres (1.715 m crown, nested inside sailor.glb 1.77 m hair/scalp!)
    #    BP3D: +X = left, +Y = posterior, +Z = superior -> WW: +X = left, +Y = up, +Z = anterior
    raw_h_m = (all_z_max - all_z_min) / 1000.0
    # Match sailor.glb skeletal frame height cleanly (skull crown ~1.73 m inside ~1.76 m scalp)
    axial_scale = 1.720 / max(raw_h_m, 1.0)

    ww_raw: dict[str, tuple[np.ndarray, np.ndarray]] = {}
    for bid, (vs, fs) in raw_meshes.items():
        w = np.stack(
            [
                (vs[:, 0] - sacrum_xy[0]) * 0.001 * axial_scale,
                (vs[:, 2] - all_z_min) * 0.001 * axial_scale,
                -(vs[:, 1] - sacrum_xy[1]) * 0.001 * axial_scale,
            ],
            axis=1,
        )
        ww_raw[bid] = (w, fs)

    # Measure exact BP3D anatomical landmarks in standing Waterworld metres
    def bone_pts(bid):
        return ww_raw[bid][0]

    # Measure exact axial alignment shift so BP3D spine/pelvis/skull sit dead-center inside CREW_REST_MALE_PLACES!
    bp_pelvis_c = 0.5 * (bone_pts("os_coxae_l").mean(axis=0) + bone_pts("os_coxae_r").mean(axis=0))
    bp_t1_c = bone_pts("vertebra_T1").mean(axis=0)
    bp_c1_c = bone_pts("atlas_C1").mean(axis=0)
    bp_skull_top = float(max(bone_pts("os_parietale_l")[:, 1].max(), bone_pts("os_frontale")[:, 1].max()))

    ww_pelvis = male_rest[slot["pelvis"]]      # (0, 0.959, -0.012)
    ww_spine5 = male_rest[slot["spine_05"]]    # (0, 1.423, -0.053)
    ww_head = male_rest[slot["head"]]          # (0, 1.580, -0.032)

    # Compute smooth axial alignment (X centered, Z aligned to torso spine & pelvis, Y matched cleanly inside scalp/sole)
    # Use a gentle 3-point vertical Z-curve shift so pelvis, T1, and C1/skull track sailor.glb's real posture!
    z_pelvis_shift = float(ww_pelvis[2] - bp_pelvis_c[2] + 0.010)
    z_t1_shift = float(ww_spine5[2] - bp_t1_c[2] - 0.006)
    z_head_shift = float(ww_head[2] - bp_c1_c[2] + 0.012)
    y_pelvis_shift = float(ww_pelvis[1] - bp_pelvis_c[1] - 0.025)
    y_skull_target = 1.725  # 35 mm below sailor.glb scalp hair top (1.76 m) — zero scalp poke-through!
    y_top_scale = (y_skull_target - (bp_pelvis_c[1] + y_pelvis_shift)) / max(bp_skull_top - bp_pelvis_c[1], 0.4)

    def axial_map(pts: np.ndarray, x_scale: float = 0.94) -> np.ndarray:
        out = pts.copy()
        out[:, 0] *= x_scale
        y_rel = out[:, 1] - bp_pelvis_c[1]
        out[:, 1] = (bp_pelvis_c[1] + y_pelvis_shift) + y_rel * np.where(y_rel >= 0.0, y_top_scale, 1.0)
        # Piecewise linear Z posture curve: pelvis -> T1 -> skull
        t_pt = np.clip((pts[:, 1] - bp_pelvis_c[1]) / max(bp_t1_c[1] - bp_pelvis_c[1], 0.1), 0.0, 1.0)
        t_th = np.clip((pts[:, 1] - bp_t1_c[1]) / max(bp_c1_c[1] - bp_t1_c[1], 0.05), 0.0, 1.0)
        dz = z_pelvis_shift * (1.0 - t_pt) + z_t1_shift * t_pt
        dz = dz * (1.0 - t_th) + z_head_shift * t_th
        out[:, 2] += dz
        # Gentle depth tuck on thoracic ribs/skull (0.93) so anterior sternum/frontal sit inside dermis
        z_mid = np.where(pts[:, 1] > bp_c1_c[1] - 0.05, ww_head[2] + 0.025, ww_spine5[2] + 0.035)
        out[:, 2] = z_mid + (out[:, 2] - z_mid) * 0.93
        return out

    # 3. Rigidly articulate Upper Limbs & Lower Limbs into exact Waterworld CREW_REST_MALE_PLACES T-pose!
    transformed: dict[str, tuple[np.ndarray, np.ndarray]] = {}
    bone_by_id = {b["id"]: b for b in bones}
    glenoid_targets: dict[str, np.ndarray] = {}
    acetab_targets: dict[str, np.ndarray] = {}

    # First transform all axial + skull + thoracic + clavicles + scapulae bones
    axial_pieces = {"pelvis", "spine_lumbar", "spine_thoracic", "thorax_cage", "spine_cervical", "skull_cranium", "skull_mandible", "pectoral_l", "pectoral_r"}
    for b in bones:
        bid = b["id"]
        if b["piece"] in axial_pieces:
            pts, fs = ww_raw[bid]
            # Keep pelvic girdle slightly wider (1.03) so hip acetabula seat directly onto CREW_REST_MALE_PLACES thigh_l/r!
            x_sc = 1.03 if b["piece"] == "pelvis" else 0.94
            w = axial_map(pts, x_scale=x_sc)
            # Seat scapula glenoid fossa & clavicle acromial end directly against glenohumeral joint `upperarm_l/r`!
            if b["piece"] in ("pectoral_l", "pectoral_r"):
                s = "l" if b["side"] == 1 else "r"
                sgn = float(b["side"])
                ww_sh = male_rest[slot[f"upperarm_{s}"]]
                scap_ref = axial_map(bone_pts(f"scapula_{s}"), x_scale=0.94)
                # Glenoid fossa sits on the superolateral corner of the scapula (top 35% of Y, outermost 12% of |X|)
                g_mask = (scap_ref[:, 1] >= np.percentile(scap_ref[:, 1], 65)) & (scap_ref[:, 0] * sgn >= np.percentile(scap_ref[:, 0] * sgn, 88))
                glenoid_cur = scap_ref[g_mask].mean(axis=0) if np.any(g_mask) else scap_ref.mean(axis=0)
                target_glenoid = np.array([ww_sh[0] - sgn * 0.014, ww_sh[1] - 0.004, ww_sh[2] - 0.004])
                d_glen = target_glenoid - glenoid_cur
                if b["id"].startswith("scapula_"):
                    w = w + d_glen
                    glenoid_targets[s] = target_glenoid + np.array([sgn * 0.012, 0.002, 0.003])
                elif b["id"].startswith("clavicula_"):
                    # Keep sternal end anchored cleanly to manubrium while sweeping acromial end to meet scapula acromion!
                    med_x = 0.020 * sgn
                    lat_t = np.clip((w[:, 0] * sgn - abs(med_x)) / max(abs(glenoid_cur[0]) - abs(med_x), 0.08), 0.0, 1.0)
                    w[:, 0] += d_glen[0] * lat_t
                    w[:, 1] += d_glen[1] * lat_t + 0.010 * lat_t
                    w[:, 2] += d_glen[2] * lat_t
            transformed[bid] = (w, fs)

    # Measure actual transformed acetabulum centers on os_coxae_l/r so femoral heads seat 100% ball-in-socket!
    for side in (1, -1):
        s = "l" if side == 1 else "r"
        sgn = float(side)
        cox = transformed[f"os_coxae_{s}"][0]
        # Acetabulum sits at lateral lower-mid os_coxae (y in 25..55% of pelvis height, outermost 25% |x|)
        y0, y1 = float(cox[:, 1].min()), float(cox[:, 1].max())
        a_mask = (cox[:, 1] >= y0 + 0.24 * (y1 - y0)) & (cox[:, 1] <= y0 + 0.54 * (y1 - y0)) & (cox[:, 0] * sgn >= np.percentile(cox[:, 0] * sgn, 76))
        acet = cox[a_mask].mean(axis=0) if np.any(a_mask) else male_rest[slot[f"thigh_{s}"]]
        acetab_targets[s] = acet

    # Articulate Left & Right Upper Limbs (humerus, ulna, radius, 8 carpals, 5 metacarpals, 14 finger phalanges)
    for side in (1, -1):
        s = "l" if side == 1 else "r"
        hum_v = bone_pts(f"humerus_{s}")
        uln_v = bone_pts(f"ulna_{s}")
        rad_v = bone_pts(f"radius_{s}")
        cap_v = bone_pts(f"capitatum_{s}")
        mid3_v = bone_pts(f"phalanx_dist_3_{s}")
        thb_v = bone_pts(f"phalanx_dist_1_{s}")
        pnk_v = bone_pts(f"phalanx_dist_5_{s}")

        # Measure true anatomical joint centers on BP3D standing arm:
        # Shoulder head = top 8% of humerus; Elbow = bottom 8% of humerus; Wrist = capitate/distal radius
        sh_bp = hum_v[hum_v[:, 1] >= np.percentile(hum_v[:, 1], 92)].mean(axis=0)
        el_bp = hum_v[hum_v[:, 1] <= np.percentile(hum_v[:, 1], 8)].mean(axis=0)
        wr_bp = 0.5 * (rad_v[rad_v[:, 1] <= np.percentile(rad_v[:, 1], 8)].mean(axis=0) + cap_v.mean(axis=0))
        tip_bp = mid3_v.mean(axis=0)
        hand_thumb_dir_bp = thb_v.mean(axis=0) - pnk_v.mean(axis=0)

        # Target Waterworld T-pose joint chain seated directly into the glenoid fossa!
        sh_ww = glenoid_targets.get(s, male_rest[slot[f"upperarm_{s}"]])
        el_ww = male_rest[slot[f"lowerarm_{s}"]]
        wr_ww = male_rest[slot[f"hand_{s}"]]
        tip_ww = male_rest[slot[f"middle_03_{s}"]]
        # In CREW_REST_MALE_PLACES, thumb is +Z (anterior) and pinky is -Z (posterior)!
        hand_thumb_dir_ww = male_rest[slot[f"thumb_03_{s}"]] - male_rest[slot[f"pinky_03_{s}"]]

        # Segment lengths (scale along bone axis to match Waterworld's arm proportions cleanly while keeping bone girth realistic!)
        hum_len_ratio = float(np.linalg.norm(el_ww - sh_ww) / max(np.linalg.norm(el_bp - sh_bp), 0.1))
        fa_len_ratio = float(np.linalg.norm(wr_ww - el_ww) / max(np.linalg.norm(wr_bp - el_bp), 0.1))
        hd_len_ratio = float(np.linalg.norm(tip_ww - wr_ww) / max(np.linalg.norm(tip_bp - wr_bp), 0.08))

        # Anatomical anterior hint in BP3D arm: thumb/biceps face +Z (slightly lateral), matching Waterworld's +Z thumb/palm-down T-pose
        hum_fn, _ = segment_rigid_map(sh_bp, el_bp, np.array([0.0, 0.0, 1.0]), sh_ww, el_ww, np.array([0.0, 0.0, 1.0]),
                                      scale_len=hum_len_ratio, radial_scale=0.90)
        fa_fn, _ = segment_rigid_map(el_bp, wr_bp, hand_thumb_dir_bp, el_ww, wr_ww, hand_thumb_dir_ww,
                                     scale_len=fa_len_ratio, radial_scale=0.90)
        hd_fn, _ = segment_rigid_map(wr_bp, tip_bp, hand_thumb_dir_bp, wr_ww, tip_ww, hand_thumb_dir_ww,
                                     scale_len=hd_len_ratio, radial_scale=0.88)

        for b in bones:
            if b["side"] != side:
                continue
            bid = b["id"]
            if b["piece"] == f"upperarm_{s}":
                transformed[bid] = (hum_fn(ww_raw[bid][0]), ww_raw[bid][1])
            elif b["piece"] == f"forearm_{s}":
                transformed[bid] = (fa_fn(ww_raw[bid][0]), ww_raw[bid][1])
            elif b["piece"] == f"hand_{s}":
                transformed[bid] = (hd_fn(ww_raw[bid][0]), ww_raw[bid][1])

    # Articulate Left & Right Lower Limbs (femur, patella, tibia, fibula, 7 tarsals, 5 metatarsals, 14 toe phalanges)
    for side in (1, -1):
        s = "l" if side == 1 else "r"
        fem_v = bone_pts(f"femur_{s}")
        tib_v = bone_pts(f"tibia_{s}")
        tal_v = bone_pts(f"talus_{s}")
        toe2_v = bone_pts(f"phalanx_pedis_dist_2_{s}")
        heel_v = bone_pts(f"calcaneus_{s}")

        hip_bp = fem_v[fem_v[:, 1] >= np.percentile(fem_v[:, 1], 93)].mean(axis=0)
        knee_bp = fem_v[fem_v[:, 1] <= np.percentile(fem_v[:, 1], 7)].mean(axis=0)
        ank_bp = tal_v.mean(axis=0)
        toe_bp = toe2_v.mean(axis=0)

        hip_ww = acetab_targets.get(s, male_rest[slot[f"thigh_{s}"]])
        knee_ww = male_rest[slot[f"calf_{s}"]]
        ank_ww = male_rest[slot[f"foot_{s}"]]
        ball_ww = male_rest[slot[f"ball_{s}"]]
        # Target toe tip ~7 cm ahead of ball_ww along foot axis
        foot_fwd = ball_ww - ank_ww
        foot_fwd[1] = 0.0
        foot_fwd /= max(np.linalg.norm(foot_fwd), 1e-6)
        toe_ww = np.array([ball_ww[0] + foot_fwd[0] * 0.075, 0.022, ball_ww[2] + foot_fwd[2] * 0.075])
        ank_foot_ww = np.array([ank_ww[0], 0.068, ank_ww[2]])

        fem_len_ratio = float(np.linalg.norm(knee_ww - hip_ww) / max(np.linalg.norm(knee_bp - hip_bp), 0.1))
        tib_len_ratio = float(np.linalg.norm(ank_foot_ww - knee_ww) / max(np.linalg.norm(ank_bp - knee_bp), 0.1))
        ft_len_ratio = float(np.linalg.norm(toe_ww - ank_foot_ww) / max(np.linalg.norm(toe_bp - ank_bp), 0.08))

        fem_fn, _ = segment_rigid_map(hip_bp, knee_bp, np.array([0.0, 0.0, 1.0]), hip_ww, knee_ww, np.array([0.0, 0.0, 1.0]),
                                      scale_len=fem_len_ratio, radial_scale=0.92)
        tib_fn, _ = segment_rigid_map(knee_bp, ank_bp, np.array([0.0, 0.0, 1.0]), knee_ww, ank_foot_ww, np.array([0.0, 0.0, 1.0]),
                                      scale_len=tib_len_ratio, radial_scale=0.92)
        ft_fn, _ = segment_rigid_map(ank_bp, toe_bp, np.array([0.0, 1.0, 0.0]), ank_foot_ww, toe_ww, np.array([0.0, 1.0, 0.0]),
                                     scale_len=min(1.02, ft_len_ratio), radial_scale=0.90)

        for b in bones:
            if b["side"] != side:
                continue
            bid = b["id"]
            if b["piece"] == f"thigh_{s}":
                transformed[bid] = (fem_fn(ww_raw[bid][0]), ww_raw[bid][1])
            elif b["piece"] == f"shin_{s}":
                transformed[bid] = (tib_fn(ww_raw[bid][0]), ww_raw[bid][1])
            elif b["piece"] == f"foot_{s}":
                w = ft_fn(ww_raw[bid][0])
                # Lift foot floor slightly above y=0.012 m so sole bones nest inside boot soles cleanly
                w[:, 1] = np.maximum(w[:, 1], 0.012)
                transformed[bid] = (w, ww_raw[bid][1])

    assert len(transformed) == len(bones), f"Transformed {len(transformed)} != {len(bones)}"

    # 4. Clean per-bone Blender decimation (keep every tiny finger/toe/carpal/tarsal bone crisp while capping huge
    #    cranium/rib/pelvis meshes -> ~74,000 total triangles across ALL 202 bones!)
    bpy.ops.wm.read_factory_settings(use_empty=True)

    def target_tris_for(b: dict) -> int:
        mc = b["motionClass"]
        if mc == 0:  # pelvis/sacrum
            return 1600
        if mc in (1, 2, 3):  # each individual vertebra (24)
            return 340
        if mc == 4:  # 21 individual skull/face bones
            return 850 if b["id"] in ("os_frontale", "os_occipitale", "os_parietale_l", "os_parietale_r", "maxilla_l", "maxilla_r") else 320
        if mc == 5:  # mandible
            return 1400
        if mc in (6, 7):  # hyoid, sternal segments
            return 320
        if mc == 8:  # each individual rib I-XII (24)
            return 360
        if mc in (9, 10):  # clavicles & scapulae
            return 750
        if mc in (11, 12, 13, 18, 20, 21):  # long limb bones (humerus, ulna, radius, femur, tibia, fibula)
            return 720
        if mc == 19:  # patella
            return 260
        if mc in (14, 15, 22, 23):  # carpals (16) & tarsals (14)
            return 160
        if mc in (16, 24):  # metacarpals (10) & metatarsals (10)
            return 180
        if mc in (26, 27):  # 28 individual BodyParts3D permanent teeth (keep cusps & crowns crisp!)
            return 210 if b["param"] >= 6 else 160
        return 130  # individual finger (28) & toe (28) phalanges!

    all_pos = []
    all_nrm = []
    all_uv = []
    all_bone = []
    all_piece = []
    all_ao = []
    all_idx = []
    bone_meta = []
    v_cursor = 0

    for b in bones:
        bid = b["id"]
        bidx = b["index"]
        pidx = b["pieceIndex"]
        pts, fs = transformed[bid]
        cap = target_tris_for(b)

        # Create Blender mesh & decimate cleanly only when exceeding cap
        me = bpy.data.meshes.new(bid)
        me.from_pydata(pts.tolist(), [], fs.tolist())
        me.update()
        ob = bpy.data.objects.new(bid, me)
        bpy.context.scene.collection.objects.link(ob)

        if len(fs) > cap:
            bpy.context.view_layer.objects.active = ob
            ob.select_set(True)
            dec = ob.modifiers.new(name="BoneDec", type="DECIMATE")
            dec.decimate_type = "COLLAPSE"
            dec.ratio = max(0.03, min(1.0, cap / float(len(fs))))
            dec.use_collapse_triangulate = True
            bpy.ops.object.modifier_apply(modifier=dec.name)
            ob.select_set(False)

        bm = bmesh.new()
        bm.from_mesh(ob.data)
        bmesh.ops.triangulate(bm, faces=bm.faces[:])
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
        bm.normal_update()
        bm.verts.ensure_lookup_table()
        bm.faces.ensure_lookup_table()

        bv = np.array([[v.co.x, v.co.y, v.co.z] for v in bm.verts], dtype=np.float32)
        bn = np.array([[v.normal.x, v.normal.y, v.normal.z] for v in bm.verts], dtype=np.float32)
        bf = np.array([[l.vert.index for l in f.loops] for f in bm.faces if len(f.loops) == 3], dtype=np.uint32)
        bm.free()
        bpy.data.objects.remove(ob, do_unlink=True)
        bpy.data.meshes.remove(me, do_unlink=True)

        if len(bv) == 0 or len(bf) == 0:
            raise RuntimeError(f"Bone {bid} collapsed to empty mesh!")

        # Normalize vertex normals defensively
        nl = np.linalg.norm(bn, axis=1, keepdims=True)
        bn = np.where(nl > 1e-6, bn / np.maximum(nl, 1e-6), np.array([0.0, 1.0, 0.0], dtype=np.float32))

        # Continuous metric triplanar UVs (1 UV unit = 0.16 m) wrapped into [0, 1] via mod-friendly scaling
        an = np.abs(bn)
        u_sc = 1.0 / 0.16
        u = np.where(an[:, 0] >= np.maximum(an[:, 1], an[:, 2]), bv[:, 2], bv[:, 0]) * u_sc
        v_uv = np.where(an[:, 1] >= np.maximum(an[:, 0], an[:, 2]), bv[:, 2], bv[:, 1]) * u_sc
        buv = np.stack([u, v_uv], axis=1).astype(np.float32)

        # Compute exact bone bounding sphere & anatomical joint pivot!
        # For ribs: costovertebral posterior pivot is closest to midline spinal column (min |x|, min z)!
        # For long limbs & phalanges: proximal joint pivot is closest to parent bone center!
        c_mid = bv.mean(axis=0)
        rad = float(np.linalg.norm(bv - c_mid, axis=1).max())
        if b["motionClass"] == 8:  # RIB -> posterior costovertebral head (closest to spine midline X=0 & posterior Z)
            score = np.abs(bv[:, 0]) * 1.4 + bv[:, 2] * 0.9
            piv = bv[np.argsort(score)[: max(3, len(bv) // 16)]].mean(axis=0)
        elif b["motionClass"] == 5:  # MANDIBLE -> TMJ condyles (top-posterior 8% of mandible!)
            score = -bv[:, 1] * 1.2 + bv[:, 2] * 1.0
            piv = bv[np.argsort(score)[: max(4, len(bv) // 12)]].mean(axis=0)
            piv[0] = 0.0
        elif b["parent"] >= 0 and b["parent"] < len(bone_meta):
            p_c = np.asarray(bone_meta[b["parent"]]["center"], dtype=np.float32)
            d_par = np.linalg.norm(bv - p_c, axis=1)
            piv = bv[np.argsort(d_par)[: max(3, len(bv) // 14)]].mean(axis=0)
        else:
            piv = c_mid.copy()

        # Subtle osteological cavity AO (inner ribcage / vertebral crevices / eye sockets darker, outer ridges crisp).
        # For the 28 individual teeth (mc 26/27), pack exact root-to-crown height (0 = deep root cementum .. 1 = enamel cusp)!
        if b["motionClass"] in (26, 27):
            y0_t, y1_t = float(bv[:, 1].min()), float(bv[:, 1].max())
            span_t = max(y1_t - y0_t, 1e-4)
            crown_t = ((y1_t - bv[:, 1]) / span_t) if b["motionClass"] == 26 else ((bv[:, 1] - y0_t) / span_t)
            ao_v = np.clip(crown_t, 0.0, 1.0).astype(np.float32)
        else:
            d_c = np.linalg.norm(bv - c_mid, axis=1)
            out_dir = (bv - c_mid) / np.maximum(d_c[:, None], 1e-5)
            ao_v = np.clip(0.58 + 0.24 * np.sum(bn * out_dir, axis=1) + 0.14 * bn[:, 1], 0.30, 0.98).astype(np.float32)

        all_pos.append(bv)
        all_nrm.append(bn)
        all_uv.append(buv)
        all_bone.append(np.full(len(bv), bidx, dtype=np.uint8))
        all_piece.append(np.full(len(bv), pidx, dtype=np.uint8))
        all_ao.append(ao_v)
        all_idx.append(bf + np.uint32(v_cursor))
        v_cursor += len(bv)

        bone_meta.append({
            "index": bidx,
            "id": bid,
            "latin": b["latin"],
            "common": b["common"],
            "parent": b["parent"],
            "driver": b["driver"],
            "motionClass": b["motionClass"],
            "pieceIndex": pidx,
            "param": b["param"],
            "side": b["side"],
            "pivot": [round(float(piv[0]), 5), round(float(piv[1]), 5), round(float(piv[2]), 5)],
            "center": [round(float(c_mid[0]), 5), round(float(c_mid[1]), 5), round(float(c_mid[2]), 5)],
            "radius": round(rad, 5),
            "tris": int(len(bf)),
        })

    pos_arr = np.concatenate(all_pos, axis=0).astype("<f4")
    nrm_arr = np.concatenate(all_nrm, axis=0).astype("<f4")
    uv_arr = np.concatenate(all_uv, axis=0).astype("<f4")
    bone_arr = np.concatenate(all_bone, axis=0).astype(np.uint8)
    piece_arr = np.concatenate(all_piece, axis=0).astype(np.uint8)
    ao_arr = np.concatenate(all_ao, axis=0).astype("<f4")
    idx_arr = np.concatenate(all_idx, axis=0).astype("<u4")

    # 5. Write compact binary source pack + metadata JSON for scripts/prepare-skeleton-continuum.mjs
    OUT_CACHE.mkdir(parents=True, exist_ok=True)
    bin_out = OUT_CACHE / "skeleton-206.bin"
    json_out = OUT_CACHE / "skeleton-206.json"

    vc = len(pos_arr)
    ic = len(idx_arr) * 3
    with bin_out.open("wb") as f:
        # Magic 'SK26', ver=1, boneCount=202, vertCount, idxCount, pad0, pad1, pad2
        f.write(struct.pack("<8I", 0x36324B53, 1, len(bones), vc, ic, 0, 0, 0))
        f.write(pos_arr.tobytes())
        f.write(nrm_arr.tobytes())
        f.write(uv_arr.tobytes())
        f.write(ao_arr.tobytes())
        f.write(bone_arr.tobytes())
        f.write(piece_arr.tobytes())
        # Pad to 4-byte boundary before u32 indices
        pad = (4 - ((vc * 2) % 4)) % 4
        if pad:
            f.write(b"\x00" * pad)
        f.write(idx_arr.ravel().tobytes())

    bounds_min = pos_arr.min(axis=0).tolist()
    bounds_max = pos_arr.max(axis=0).tolist()
    meta_doc = {
        "format": "waterworld.human-skeleton-206-source",
        "version": 1,
        "classicalBones": 206,
        "macroscopicBones": len(bones),
        "vertices": vc,
        "triangles": int(ic // 3),
        "bounds": {"min": [round(x, 4) for x in bounds_min], "max": [round(x, 4) for x in bounds_max]},
        "bones": bone_meta,
    }
    json_out.write_text(json.dumps(meta_doc, indent=2), encoding="utf-8")
    print(
        f"[phase2] Built 206-bone BodyParts3D T-pose skeleton: {len(bones)} macroscopic bones, "
        f"{vc} verts, {ic//3} tris\n"
        f"  bounds min={[round(x,3) for x in bounds_min]} max={[round(x,3) for x in bounds_max]}\n"
        f"  wrote {bin_out} ({bin_out.stat().st_size/1024:.1f} KB) + {json_out}"
    )


def main():
    if "--blender-phase2" in sys.argv:
        idx = sys.argv.index("--blender-phase2")
        phase2_blender_build(pathlib.Path(sys.argv[idx + 1]))
        return

    prepare_bone_pbr_textures()
    spec = load_js_manifest()
    with tempfile.TemporaryDirectory(prefix="skel206_") as td:
        spec_p = pathlib.Path(td) / "spec.json"
        spec_p.write_text(json.dumps(spec), encoding="utf-8")
        subprocess.run(
            [BLENDER_BIN, "-b", "-P", str(pathlib.Path(__file__).resolve()), "--", "--blender-phase2", str(spec_p)],
            check=True,
        )


if __name__ == "__main__":
    main()
