#!/usr/bin/env python3
# Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
"""Universal 3D spherical eyeball & sculpted socket pass for ANY fitted Waterworld human GLB.

Follows the exact physical 3D eyeball architecture from scripts/bake-crew-meshes.py so EVERY human
body — dressed or undressed, Hyper3D or Tripo — renders through the exact same real 3D eyeball pipeline:
  1. Reserves the bottom glTF UV strip v_gl in [0.78, 1.00] (u_c=0.25, v_gl_c=0.89, r_uv=0.095):
     - If the input GLB's UVs already fit inside v_gl <= 0.775 (e.g. from scripts/repack-crew-uv.py),
       keeps body/clothing texels untouched with zero resampling.
     - Otherwise smoothly rescales existing body/clothing UVs into v_gl in [0.00, 0.765] and fits
       the existing diffuse texture into the top 76.5% band.
  2. Measures exact left & right eye opening centers, IPD, and eyelid rims directly from the fitted
     3D mesh + skeleton FACIAL_{L,R}_Eye landmarks + albedo texture (immune to inner-brow shadows).
  3. Smoothly relaxes jagged lash overhangs, gently opens excessively squinted upper lids so the
     eye stays alert & readable under Idle head pitch, and mathematically recesses the inner almond
     palpebral backing strictly BEHIND the 3D eyeball sphere (zero skin poke-through at any angle).
  4. Paints a crisp, high-resolution procedural eyeball patch (warm off-white sclera, radial-fiber
     iris with collarette, dark limbal ring, corneal caustic, upper-lid AO, and jet-black pupil)
     into the reserved UV strip at full atlas resolution (778 x 778 px at 4K).
  5. Appends two symmetric 24x16 concentric-ring 3D UV-sphere eyeballs (R = 11.8 mm, 1,440 tris,
     skinned 100% to `head`, tagged `_REGION = 0`, mapped to u_c=0.25, v_gl_c=0.89, r_uv=0.095)
     and sets `extras.has3DEyeballs = true` so js/wgsl/crew-continuum.js drives live blinking,
     conjugate micro-saccade gaze, wet cornea specular, catchlight, and tear-duct meniscus.

Usage:
  python3 scripts/add-crew-eyeballs.py IN.glb [OUT.glb] [--iris=hazel|steel] [--preview=out.png]
"""
import argparse
import io
import json
import math
import struct
import sys
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / 'scripts'))
from crew_skeleton import JOINTS  # noqa: E402

JOINT_INDEX = {name: i for i, name in enumerate(JOINTS)}
COMPONENT_DTYPE = {5121: np.uint8, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}
TYPE_WIDTH = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4, 'MAT4': 16}

EYE_U_C = 0.25
EYE_V_GL_C = 0.89
EYE_R_UV = 0.095
EYE_STRIP_TOP_GL = 0.775


def linear_from_srgb(c):
    return np.where(c <= 0.04045, c / 12.92, np.power(np.maximum(c + 0.055, 0.0) / 1.055, 2.4)).astype(np.float32)


def srgb_from_linear(c):
    return np.where(c <= 0.0031308, c * 12.92, 1.055 * np.power(np.maximum(c, 1e-12), 1.0 / 2.4) - 0.055).astype(np.float32)


def read_glb(path: Path):
    data = path.read_bytes()
    jlen = struct.unpack_from('<I', data, 12)[0]
    g = json.loads(data[20:20 + jlen])
    bin_data = data[20 + jlen + 8:]
    return g, bin_data


def read_accessor(g, bin_data, idx):
    a = g['accessors'][idx]
    v = g['bufferViews'][a['bufferView']]
    off = v.get('byteOffset', 0) + a.get('byteOffset', 0)
    dt = COMPONENT_DTYPE[a['componentType']]
    w = TYPE_WIDTH[a['type']]
    arr = np.frombuffer(bin_data, dtype=dt, count=a['count'] * w, offset=off).copy()
    return arr.reshape(-1, w) if w > 1 else arr


def joint_rest_positions(g, bin_data):
    skin = g['skins'][0]
    names = [g['nodes'][ni].get('name', '') for ni in skin['joints']]
    ibms = read_accessor(g, bin_data, skin['inverseBindMatrices']).astype(np.float64).reshape(-1, 4, 4)
    out = {}
    for name, ibm_col in zip(names, ibms):
        m = ibm_col.T  # glTF column-major -> row-major
        out[name] = np.linalg.inv(m)[:3, 3].astype(np.float32)
    return out


def measure_eyes(pos, uv, img_rgb_u8, jpos):
    """Measures exact left/right iris & socket centers using a sclera-flanked 2D matched filter
    anchored to FACIAL_{L,R}_Eye priors — completely immune to upper lash lines and brow shadows."""
    H, W = img_rgb_u8.shape[:2]
    ux = np.clip((uv[:, 0] * W).astype(np.int32), 0, W - 1)
    vy = np.clip((uv[:, 1] * H).astype(np.int32), 0, H - 1)
    v_srgb = img_rgb_u8[vy, ux].astype(np.float32) / 255.0
    v_lin = linear_from_srgb(v_srgb)
    v_luma = v_lin @ np.array([0.299, 0.587, 0.114], dtype=np.float32)
    v_warm = (v_lin[:, 0] - v_lin[:, 2]) / np.maximum(v_luma + 0.08, 0.08)

    ymax = float(pos[:, 1].max())
    female = ymax < 1.73
    if 'FACIAL_L_Eye' in jpos and 'FACIAL_R_Eye' in jpos:
        el_j, er_j = jpos['FACIAL_L_Eye'], jpos['FACIAL_R_Eye']
        x_mid = float(0.5 * (el_j[0] + er_j[0]))
        ipd_prior = float(np.clip(0.5 * (el_j[0] - er_j[0]), 0.0320, 0.0375))
        eye_y_est = float(0.5 * (el_j[1] + er_j[1]))
        eye_z_est = float(0.5 * (el_j[2] + er_j[2]))
    else:
        x_mid = 0.0
        ipd_prior = 0.0325 if female else 0.0345
        eye_y_est = ymax - 0.105
        eye_z_est = float(np.percentile(pos[pos[:, 1] > ymax - 0.20, 2], 80))

    # Cross-check sagittal midline from nose tip prominence (true anatomical face center!)
    nose_y_est = eye_y_est - 0.038
    nose_m = (np.abs(pos[:, 0] - x_mid) < 0.020) & (np.abs(pos[:, 1] - nose_y_est) < 0.018) & (pos[:, 2] > eye_z_est + 0.005)
    nose_pts = pos[nose_m]
    if len(nose_pts) > 10:
        x_nose = float(nose_pts[nose_pts[:, 2] > np.percentile(nose_pts[:, 2], 95), 0].mean())
        x_mid = 0.35 * x_mid + 0.65 * x_nose

    # Rasterize a tiny 1 mm front-view orthographic map around each eye socket and find the EXACT iris center
    # via sclera-flanked matched filter: dark circular iris/pupil flanked left & right by brighter low-warmth sclera!
    eyes = {}
    for side, sgn in (('R', -1.0), ('L', +1.0)):
        cx_prior = x_mid + sgn * ipd_prior
        # Gather front-facing vertices in a +/- 16mm x +/- 12mm box around orbital prior
        em = (
            (np.abs(pos[:, 0] - cx_prior) < 0.016)
            & (np.abs(pos[:, 1] - eye_y_est) < 0.012)
            & (pos[:, 2] > eye_z_est - 0.012)
        )
        ep = pos[em]
        el = v_luma[em]
        ew = v_warm[em]
        if len(ep) < 20:
            cx, cy, cz_surf, fiss_h = cx_prior, eye_y_est, eye_z_est + 0.010, 0.0080
        else:
            # Evaluate matched filter on a 1 mm grid within +/- 8mm X, [-5mm, +5mm] Y of orbital prior
            best_score = -1e9
            best_xy = (cx_prior, eye_y_est)
            xs_cand = np.linspace(cx_prior - 0.008, cx_prior + 0.008, 17)
            ys_cand = np.linspace(eye_y_est - 0.005, eye_y_est + 0.005, 11)
            for yc in ys_cand:
                dy_e = ep[:, 1] - yc
                band_y = np.abs(dy_e) < 0.0042
                if band_y.sum() < 12:
                    continue
                ep_y = ep[band_y]
                el_y = el[band_y]
                ew_y = ew[band_y]
                dy_y = dy_e[band_y]
                for xc in xs_cand:
                    dx_y = ep_y[:, 0] - xc
                    r_core = (dx_y * dx_y + dy_y * dy_y) < (0.0042 ** 2)
                    m_left = (dx_y > -0.0105) & (dx_y < -0.0050) & (np.abs(dy_y) < 0.0028)
                    m_right = (dx_y > 0.0050) & (dx_y < 0.0105) & (np.abs(dy_y) < 0.0028)
                    if r_core.sum() < 3 or (m_left.sum() + m_right.sum()) < 4:
                        continue
                    l_core = float(np.percentile(el_y[r_core], 35))
                    # Require BOTH flanks to be lighter than the core (rejects horizontal lash line & brow!)
                    l_l = float(np.median(el_y[m_left])) if m_left.any() else l_core
                    l_r = float(np.median(el_y[m_right])) if m_right.any() else l_core
                    w_l = float(np.median(ew_y[m_left])) if m_left.any() else 0.5
                    w_r = float(np.median(ew_y[m_right])) if m_right.any() else 0.5
                    # Flank contrast (geometric min favors true centered iris over one-sided nose shadow!)
                    flank_contrast = 0.65 * min(l_l - l_core, l_r - l_core) + 0.35 * (0.5 * (l_l + l_r) - l_core)
                    # Gentle prior toward anatomical (cx_prior, eye_y_est) so flat/closed eyes stay dead-centered!
                    prior_pen = 12.0 * ((xc - cx_prior) ** 2 + 1.4 * (yc - eye_y_est) ** 2)
                    score = flank_contrast * 2.2 - 0.55 * l_core - 0.12 * (w_l + w_r) - prior_pen
                    if score > best_score:
                        best_score = score
                        best_xy = (float(xc), float(yc))
            cx, cy = best_xy
            near_c = (np.abs(ep[:, 0] - cx) < 0.0055) & (np.abs(ep[:, 1] - cy) < 0.0040)
            cz_surf = float(np.percentile(ep[near_c, 2], 60)) if near_c.any() else float(np.percentile(ep[:, 2], 60))
            # Measure actual painted vertical eye span (sclera+iris low-warmth or dark core inside +/- 5mm of cx)
            col_m = (np.abs(ep[:, 0] - cx) < 0.0055) & (np.abs(ep[:, 1] - cy) < 0.0075)
            fiss_h = 0.0080
            if col_m.sum() >= 10:
                cw = ew[col_m]
                cl = el[col_m]
                cp = ep[col_m]
                eye_pix = (cl < np.percentile(cl, 35)) | (cw < np.percentile(cw, 35))
                if eye_pix.sum() >= 6:
                    fiss_h = float(np.percentile(cp[eye_pix, 1], 92) - np.percentile(cp[eye_pix, 1], 8))

        lid_u = (np.abs(pos[:, 0] - cx) < 0.007) & (pos[:, 1] > cy + 0.0048) & (pos[:, 1] < cy + 0.0115) & (pos[:, 2] > eye_z_est - 0.008)
        lid_l = (np.abs(pos[:, 0] - cx) < 0.007) & (pos[:, 1] < cy - 0.0042) & (pos[:, 1] > cy - 0.0105) & (pos[:, 2] > eye_z_est - 0.008)
        zu_rim = float(np.percentile(pos[lid_u, 2], 70)) if lid_u.any() else cz_surf + 0.002
        zl_rim = float(np.percentile(pos[lid_l, 2], 70)) if lid_l.any() else cz_surf - 0.001
        eyes[side] = {
            'cx': cx, 'cy': cy, 'cz_surf': cz_surf,
            'zu_rim': zu_rim, 'zl_rim': zl_rim, 'fiss_h': fiss_h,
        }

    # Strict bilateral gaze symmetry about x_mid (max +/- 1.2mm deviation so zero wall-eye or cross-eye!)
    # and harmonize Y so both eyes look straight ahead on the exact same horizontal plane.
    eye_y_avg = 0.5 * (eyes['R']['cy'] + eyes['L']['cy'])
    ipd_r = max(0.028, x_mid - eyes['R']['cx'])
    ipd_l = max(0.028, eyes['L']['cx'] - x_mid)
    # Use the mean IPD clamped to real adult human anatomy (31.0..37.8 mm half-IPD)
    ipd_half = float(np.clip(0.5 * (ipd_r + ipd_l), 0.0310, 0.0378))
    fiss_h_mean = 0.5 * (eyes['R']['fiss_h'] + eyes['L']['fiss_h'])
    R_eye = 0.0118

    specs = {}
    for side, sgn in (('R', -1.0), ('L', +1.0)):
        e = eyes[side]
        cx_sym = x_mid + sgn * ipd_half
        cx_final = float(np.clip(0.25 * e['cx'] + 0.75 * cx_sym, cx_sym - 0.0012, cx_sym + 0.0012))
        # Socket center Y stays at eye_y_avg; eyeball sphere sits +0.7mm higher so upper lid naturally rests
        # across the top ~12% of the iris (calm, natural human expression — zero startled white above iris!).
        cy_socket = float(np.clip(e['cy'], eye_y_avg - 0.0004, eye_y_avg + 0.0004))
        cy_ball = cy_socket + 0.0007
        z_apex = min(e['cz_surf'] - 0.0003, e['zu_rim'] - 0.0016)
        z_apex = max(z_apex, e['zl_rim'] - 0.0002)
        cz_center = z_apex - R_eye
        specs[side] = {
            'center_gl': np.array([cx_final, cy_ball, cz_center], dtype=np.float32),
            'socket_cy': float(cy_socket),
            'z_apex': float(z_apex),
            'zu_rim': float(e['zu_rim']),
            'zl_rim': float(e['zl_rim']),
            'cz_surf': float(e['cz_surf']),
            'radius': R_eye,
        }
        print(
            f"  [eye-{side}] center=({cx_final:+.4f}, {cy_ball:.4f}, {cz_center:.4f}) "
            f"apex_z={z_apex:.4f} (surf={e['cz_surf']:.4f}, u_rim={e['zu_rim']:.4f}, l_rim={e['zl_rim']:.4f}, fiss_h={e['fiss_h']*1000:.1f}mm)"
        )

    return {
        'x_mid': x_mid, 'ymax': ymax, 'female': female, 'eye_y': eye_y_avg,
        'ipd_half': ipd_half, 'fiss_h': fiss_h_mean, 'eyes': specs,
    }


def sculpt_sockets_and_lids(pos, nrm, idx, face_info):
    """Anatomically sculpts smooth upper & lower eyelid margins wrapping IN FRONT OF the 3D eyeball sphere
    (zero lower-lid poke-through, zero leftover painted sclera below!) and recesses the inner almond palpebral
    backing cleanly BEHIND the 3D eyeball sphere, then recomputes smooth area-weighted vertex normals."""
    pos = pos.copy()
    nrm = nrm.copy()
    # Natural anatomical palpebral aperture (upper lid rests across top ~12% of iris, lower lid kisses bottom!)
    rx_open = 0.0132 if face_info['female'] else 0.0134
    ry_u = 0.0052 if face_info['female'] else 0.0050
    ry_l = 0.0049 if face_info['female'] else 0.0048

    tris = idx.reshape(-1, 3)
    modified = np.zeros(len(pos), dtype=bool)
    rim_mask = np.zeros(len(pos), dtype=bool)
    recessed = 0
    lifted = 0

    for side, sgn in (('R', -1.0), ('L', +1.0)):
        sp = face_info['eyes'][side]
        cx, cy_ball, cz = [float(x) for x in sp['center_gl']]
        cy = float(sp.get('socket_cy', cy_ball))
        R = float(sp['radius'])
        z_apex = sp['z_apex']

        m_orb = (
            (np.abs(pos[:, 0] - cx) < rx_open * 1.95)
            & (pos[:, 1] > cy - ry_l * 2.8)
            & (pos[:, 1] < cy + ry_u * 3.0)
            & (pos[:, 2] > cz - 0.006)
        )
        if not m_orb.any():
            continue
        oi = np.nonzero(m_orb)[0]
        gx = pos[oi, 0]
        gy = pos[oi, 1]
        gz = pos[oi, 2]

        dx_raw = (gx - cx) / rx_open
        dx_out = dx_raw * sgn
        # Real human eye: subtle upward outer-canthus tilt (+0.6mm)
        canthus_tilt = 0.0006 * np.clip(dx_out, -1.0, 1.0)
        dy_c = gy - (cy + canthus_tilt)
        ry_eff = np.where(dy_c >= 0.0, ry_u, ry_l)
        taper = np.maximum(0.26, 1.0 - 0.42 * np.minimum(1.0, dx_raw * dx_raw))
        r_alm = np.hypot(dx_raw, dy_c / (ry_eff * taper))

        rr2 = (gx - cx) ** 2 + (gy - cy_ball) ** 2
        sphere_z = cz + np.sqrt(np.maximum(0.0, R * R - rr2))

        # 1. INNER PALPEBRAL APERTURE (r_alm < 1.0): smoothly curve skin INWARD behind the eyeball sphere!
        in_m = r_alm < 1.0
        if in_m.any():
            ii = oi[in_m]
            r_in = r_alm[in_m]
            w_in = 0.5 * (1.0 + np.cos(math.pi * r_in))
            w_steep = np.power(np.clip(1.0 - r_in, 0.0, 1.0), 0.52)
            target_in = np.minimum(gz[in_m] - 0.0040 * w_in, sphere_z[in_m] - 0.0038 * w_steep)
            push = target_in < gz[in_m]
            if push.any():
                pi = ii[push]
                pos[pi, 2] = target_in[push]
                modified[pi] = True
                recessed += int(push.sum())

        # 2. EYELID MARGIN COLLAR (0.94 <= r_alm <= 1.75): guarantee fleshy eyelid skin wraps smoothly
        #    IN FRONT OF the 3D eyeball sphere everywhere around the full 360° rim (ZERO lower-lid shelf or poke-through!)
        col_m = (r_alm >= 0.94) & (r_alm <= 1.75)
        if col_m.any():
            ci = oi[col_m]
            rc = r_alm[col_m]
            ramp_in = np.clip((rc - 0.94) / 0.24, 0.0, 1.0)
            ramp_in = ramp_in * ramp_in * (3.0 - 2.0 * ramp_in)
            ramp_out = 1.0 - np.clip((rc - 1.18) / 0.57, 0.0, 1.0)
            ramp_out = ramp_out * ramp_out * (3.0 - 2.0 * ramp_out)
            w_col = ramp_in * ramp_out
            lid_thick = np.where(dy_c[col_m] >= 0.0, 0.0016, 0.0013)
            min_z = sphere_z[col_m] + lid_thick * w_col
            max_hood = z_apex + 0.0046
            cur_z = pos[ci, 2]
            new_z = np.maximum(cur_z, min_z)
            over_hood = np.maximum(0.0, new_z - max_hood) * np.where(dy_c[col_m] > 0.0, w_col, 0.0)
            new_z = new_z - np.minimum(over_hood * 0.30, 0.0014)
            changed = np.abs(new_z - cur_z) > 1e-5
            if changed.any():
                pos[ci[changed], 2] = new_z[changed]
                modified[ci[changed]] = True
                lifted += int(changed.sum())
            rim_mask[ci[(rc >= 0.94) & (rc <= 1.62)]] = True

    # 3. Gentle 6-iteration Laplacian Z-smoothing strictly along the eyelid margin collar (silky soft lower lid!)
    if rim_mask.any():
        rim_touch = rim_mask[tris].any(axis=1)
        rt = tris[rim_touch]
        deg = np.zeros(len(pos), dtype=np.float32)
        for a_k, b_k in ((0, 1), (1, 2), (2, 0)):
            np.add.at(deg, rt[:, a_k], 1.0)
            np.add.at(deg, rt[:, b_k], 1.0)
        ri = np.nonzero(rim_mask & (deg > 0))[0]
        for _ in range(6):
            acc_z = np.zeros(len(pos), dtype=np.float32)
            for a_k, b_k in ((0, 1), (1, 2), (2, 0)):
                np.add.at(acc_z, rt[:, a_k], pos[rt[:, b_k], 2])
                np.add.at(acc_z, rt[:, b_k], pos[rt[:, a_k], 2])
            avg_z = acc_z[ri] / deg[ri]
            pos[ri, 2] = pos[ri, 2] * 0.60 + avg_z * 0.40
            modified[ri] = True

    # 4. Recompute smooth area-weighted normals strictly for triangles touching modified eyelid/socket vertices
    touch = modified[tris].any(axis=1)
    if touch.any():
        t_verts = np.unique(tris[touch])
        ring_tri = np.isin(tris, t_verts).any(axis=1)
        rt = tris[ring_tri]
        p0, p1, p2 = pos[rt[:, 0]], pos[rt[:, 1]], pos[rt[:, 2]]
        fn = np.cross(p1 - p0, p2 - p0)
        acc_n = np.zeros_like(nrm)
        for k in range(3):
            np.add.at(acc_n, rt[:, k], fn)
        lens = np.linalg.norm(acc_n[modified], axis=1, keepdims=True)
        valid = (lens[:, 0] > 1e-12)
        mi = np.nonzero(modified)[0][valid]
        nrm[mi] = (acc_n[mi] / lens[valid]).astype(np.float32)

    print(f"  [eyelid-sculpt] recessed={recessed} socket verts, wrapped={lifted} eyelid-margin verts, smoothed={int(rim_mask.sum())} rim verts, updated {int(modified.sum())} normals")
    return pos, nrm


def paint_eyeball_texture_patch(rgb_srgb_u8, iris_style='hazel', u_c=EYE_U_C, v_gl_c=EYE_V_GL_C, r_uv=EYE_R_UV):
    """Paints a photo-realistic, naturally-shaded procedural eyeball texture into the reserved bottom glTF strip
    v_gl in [0.775, 1.00] (matching scripts/bake-crew-meshes.py & js/wgsl/crew-continuum.js verbatim!)."""
    out = rgb_srgb_u8.copy()
    H, W = out.shape[:2]
    y_start = int(round(EYE_STRIP_TOP_GL * H))
    yy, xx = np.mgrid[y_start:H, 0:W].astype(np.float32)
    u = (xx + 0.5) / W
    v_gl = (yy + 0.5) / H

    du = (u - u_c) / r_uv
    dv = (v_gl_c - v_gl) / r_uv  # +dv = UP on eyeball (matches WGSL: eyeDv = (0.89 - v.uv.y)/0.095!)
    r = np.hypot(du, dv)
    ang = np.arctan2(dv, du)

    # Natural grounded warm off-white sclera (realistic outdoor value ~0.72 sRGB at center, NEVER stark neon white!)
    sclera_center = linear_from_srgb(np.array([0.74, 0.70, 0.66], dtype=np.float32))
    sclera_edge = linear_from_srgb(np.array([0.46, 0.36, 0.32], dtype=np.float32))
    edge_t = np.clip((r - 0.34) / 0.44, 0.0, 1.0)
    edge_t = edge_t * edge_t * (3.0 - 2.0 * edge_t)
    col = sclera_center[None, None, :] * (1.0 - edge_t[..., None]) + sclera_edge[None, None, :] * edge_t[..., None]

    # Organic rosy vascular warmth toward inner/outer canthi corners
    corner_warm = np.clip((np.abs(du) - 0.36) / 0.34, 0.0, 1.0) * (1.0 - np.clip(np.abs(dv) / 0.32, 0.0, 1.0))
    pink_tint = linear_from_srgb(np.array([0.58, 0.35, 0.30], dtype=np.float32))
    col = col * (1.0 - 0.45 * corner_warm[..., None]) + pink_tint[None, None, :] * (0.45 * corner_warm[..., None])

    # Crisp anatomical iris (matching scripts/bake-crew-meshes.py: r_iris=0.355, crisp black pupil r_pupil=0.145)
    r_iris = 0.355
    r_pupil = 0.145
    iris_frac = np.clip((r - r_pupil) / max(1e-4, r_iris - r_pupil), 0.0, 1.0)

    fib = (
        0.50 * np.sin(ang * 36.0 + np.sin(ang * 7.0) * 1.4)
        + 0.32 * np.sin(ang * 74.0 - iris_frac * 5.0 + 1.1)
        + 0.18 * np.cos(ang * 128.0 + iris_frac * 9.0)
    )
    fib_mod = 0.80 + 0.30 * fib

    if iris_style == 'steel':
        iris_inner = linear_from_srgb(np.array([0.44, 0.38, 0.26], dtype=np.float32))
        iris_mid = linear_from_srgb(np.array([0.22, 0.31, 0.36], dtype=np.float32))
        iris_limbus = linear_from_srgb(np.array([0.05, 0.07, 0.09], dtype=np.float32))
    else:
        # Rich deep warm hazel-chestnut iris (looks vivid yet 100% authentic in sun & shade)
        iris_inner = linear_from_srgb(np.array([0.45, 0.27, 0.13], dtype=np.float32))
        iris_mid = linear_from_srgb(np.array([0.26, 0.14, 0.07], dtype=np.float32))
        iris_limbus = linear_from_srgb(np.array([0.055, 0.038, 0.030], dtype=np.float32))

    t_col = np.clip(iris_frac / 0.40, 0.0, 1.0)
    iris_rgb = iris_inner[None, None, :] * (1.0 - t_col[..., None]) + iris_mid[None, None, :] * t_col[..., None]
    iris_rgb *= fib_mod[..., None]

    # Natural lower-iris corneal caustic brightening
    caustic = 0.80 + 0.38 * np.clip(-dv / r_iris, -0.5, 1.0)
    iris_rgb *= caustic[..., None]

    # Crisp dark outer limbal ring (outer 24% of iris)
    limb_t = np.clip((iris_frac - 0.74) / 0.26, 0.0, 1.0)
    limb_t = limb_t * limb_t
    iris_rgb = iris_rgb * (1.0 - limb_t[..., None] * 0.86) + iris_limbus[None, None, :] * (limb_t[..., None] * 0.86)

    iris_mask = 1.0 - np.clip((r - (r_iris - 0.014)) / 0.022, 0.0, 1.0)
    iris_mask = iris_mask * iris_mask * (3.0 - 2.0 * iris_mask)
    col = col * (1.0 - iris_mask[..., None]) + iris_rgb * iris_mask[..., None]

    # Deep crisp centered black pupil
    pupil_rgb = linear_from_srgb(np.array([0.018, 0.016, 0.018], dtype=np.float32))
    pupil_mask = 1.0 - np.clip((r - (r_pupil - 0.008)) / 0.014, 0.0, 1.0)
    pupil_mask = pupil_mask * pupil_mask * (3.0 - 2.0 * pupil_mask)
    col = col * (1.0 - pupil_mask[..., None]) + pupil_rgb[None, None, :] * pupil_mask[..., None]

    # Realistic upper-eyelid ambient occlusion shadow across top of eyeball (nestles eye deeply under lid!)
    lid_sh = np.clip((dv - 0.06) / 0.34, 0.0, 1.0)
    lid_sh = lid_sh * lid_sh * (3.0 - 2.0 * lid_sh)
    col *= (1.0 - 0.50 * lid_sh[..., None])

    # Soft lower-lid tear-line shadow at bottom + corner socket shadow
    bot_sh = np.clip((-dv - 0.20) / 0.28, 0.0, 1.0)
    col *= (1.0 - 0.26 * bot_sh[..., None])

    srgb_patch = np.round(np.clip(srgb_from_linear(col), 0.0, 1.0) * 255.0).astype(np.uint8)
    out[y_start:H, :, :] = srgb_patch
    return out


def build_eyeball_mesh_arrays(face_info, u_c=EYE_U_C, v_gl_c=EYE_V_GL_C, r_uv=EYE_R_UV, u_segs=24, v_segs=16):
    """Builds two watertight, seam-welded, 100% symmetric 3D UV-sphere eyeballs (front pole +Z, CCW outward normals),
    skinned 100% to `head`, tagged `_REGION = 0`, mapped to the reserved procedural eye UV patch."""
    positions, normals, uvs_gl, indices = [], [], [], []
    head_slot = JOINT_INDEX['head']

    for side in ('L', 'R'):
        sp = face_info['eyes'][side]
        cx, cy, cz = [float(x) for x in sp['center_gl']]
        R = float(sp['radius'])

        # Front corneal pole (+Z)
        front_pole = len(positions)
        positions.append((cx, cy, cz + R))
        normals.append((0.0, 0.0, 1.0))
        uvs_gl.append((u_c, v_gl_c))

        # Interior latitude rings (iv = 1 .. v_segs - 1), seam-welded around phi
        ring_starts = []
        for iv in range(1, v_segs):
            ring_starts.append(len(positions))
            theta = (iv / v_segs) * math.pi  # 0 = +Z front cornea, pi/2 = equator, pi = -Z back
            st = math.sin(theta)
            ct = math.cos(theta)
            r_norm = min(1.10, theta / (math.pi * 0.5))
            for iu in range(u_segs):
                phi = (iu / u_segs) * math.tau
                cp = math.cos(phi)
                sp_a = math.sin(phi)
                nx, ny, nz = st * cp, st * sp_a, ct
                positions.append((cx + nx * R, cy + ny * R, cz + nz * R))
                normals.append((nx, ny, nz))
                # +ny (sp_a > 0) = UP on eyeball -> smaller v_gl (matches eyeDv = (0.89 - v_gl)/0.095!)
                u_tex = u_c + r_norm * cp * r_uv
                v_gl_tex = v_gl_c - r_norm * sp_a * r_uv
                uvs_gl.append((u_tex, v_gl_tex))

        # Back pole (-Z, buried inside skull)
        back_pole = len(positions)
        positions.append((cx, cy, cz - R))
        normals.append((0.0, 0.0, -1.0))
        uvs_gl.append((u_c + 1.05 * r_uv, v_gl_c))

        # Front cap (CCW outward +Z)
        r0 = ring_starts[0]
        for iu in range(u_segs):
            iu_n = (iu + 1) % u_segs
            indices.extend([front_pole, r0 + iu, r0 + iu_n])

        # Middle quad bands (CCW outward radial)
        for ri in range(len(ring_starts) - 1):
            ra = ring_starts[ri]
            rb = ring_starts[ri + 1]
            for iu in range(u_segs):
                iu_n = (iu + 1) % u_segs
                a, b, c, d = ra + iu, ra + iu_n, rb + iu_n, rb + iu
                indices.extend([a, d, b, b, d, c])

        # Back cap (CCW outward -Z)
        rl = ring_starts[-1]
        for iu in range(u_segs):
            iu_n = (iu + 1) % u_segs
            indices.extend([rl + iu, back_pole, rl + iu_n])

    n = len(positions)
    jnt = np.zeros((n, 4), dtype=np.uint8)
    jnt[:, 0] = head_slot
    wgt = np.zeros((n, 4), dtype=np.float32)
    wgt[:, 0] = 1.0
    reg = np.zeros((n, 4), dtype=np.uint8)  # _REGION = 0 (3D eyeball!)
    return (
        np.array(positions, dtype=np.float32),
        np.array(normals, dtype=np.float32),
        np.array(uvs_gl, dtype=np.float32),
        jnt,
        wgt,
        reg,
        np.array(indices, dtype=np.uint32),
    )


def render_preview(pos, nrm, uv, idx, img_rgb_u8, face_info, out_path: Path):
    """Fast orthographic 3-angle (-14 deg Idle tilt, 0 deg straight, +12 deg looking up) eye verification sheet."""
    H, W = img_rgb_u8.shape[:2]
    lin = linear_from_srgb(img_rgb_u8.astype(np.float32) / 255.0)
    cy = face_info['eye_y']
    cx = face_info['x_mid']
    cz = 0.5 * (face_info['eyes']['L']['z_apex'] + face_info['eyes']['R']['z_apex'])
    center = np.array([cx, cy, cz], dtype=np.float32)
    fm = (np.abs(pos[:, 0] - cx) < 0.085) & (np.abs(pos[:, 1] - cy) < 0.068) & (pos[:, 2] > cz - 0.05)
    tris = idx.reshape(-1, 3)
    fidx = tris[fm[tris].all(axis=1)]
    sun = np.array([0.40, 0.52, 0.76], dtype=np.float32)
    sun /= np.linalg.norm(sun)
    S = 280
    strips = []
    for pitch_deg in (+14, 0, -12):
        th = math.radians(pitch_deg)
        c, s = math.cos(th), math.sin(th)
        p = pos - center
        pr = np.stack([p[:, 0], p[:, 1] * c - p[:, 2] * s, p[:, 1] * s + p[:, 2] * c], axis=1)
        nr = np.stack([nrm[:, 0], nrm[:, 1] * c - nrm[:, 2] * s, nrm[:, 1] * s + nrm[:, 2] * c], axis=1)
        p2x = (pr[:, 0] + 0.072) / 0.144 * S
        p2y = (0.056 - pr[:, 1]) / 0.112 * S
        zbuf = np.full((S, S), -1e9, dtype=np.float32)
        img = np.zeros((S, S, 3), dtype=np.float32)
        for a, b, cc in fidx:
            xs = (p2x[a], p2x[b], p2x[cc])
            ys = (p2y[a], p2y[b], p2y[cc])
            x0 = max(0, int(min(xs)))
            x1 = min(S - 1, int(max(xs)) + 1)
            y0 = max(0, int(min(ys)))
            y1 = min(S - 1, int(max(ys)) + 1)
            denom = (ys[1] - ys[2]) * (xs[0] - xs[2]) + (xs[2] - xs[1]) * (ys[0] - ys[2])
            if abs(denom) < 1e-6:
                continue
            for py_i in range(y0, y1 + 1):
                for px_i in range(x0, x1 + 1):
                    w0 = ((ys[1] - ys[2]) * (px_i - xs[2]) + (xs[2] - xs[1]) * (py_i - ys[2])) / denom
                    w1 = ((ys[2] - ys[0]) * (px_i - xs[2]) + (xs[0] - xs[2]) * (py_i - ys[2])) / denom
                    w2 = 1.0 - w0 - w1
                    if w0 >= -1e-4 and w1 >= -1e-4 and w2 >= -1e-4:
                        z = w0 * pr[a, 2] + w1 * pr[b, 2] + w2 * pr[cc, 2]
                        if z > zbuf[py_i, px_i]:
                            zbuf[py_i, px_i] = z
                            uu = w0 * uv[a, 0] + w1 * uv[b, 0] + w2 * uv[cc, 0]
                            vv = w0 * uv[a, 1] + w1 * uv[b, 1] + w2 * uv[cc, 1]
                            nn = w0 * nr[a] + w1 * nr[b] + w2 * nr[cc]
                            nn /= max(float(np.linalg.norm(nn)), 1e-6)
                            col = lin[int(np.clip(vv * H, 0, H - 1)), int(np.clip(uu * W, 0, W - 1))]
                            ndl = max(0.0, float(np.dot(nn, sun)))
                            # Add wet corneal catchlight on eyeball UV patch
                            spec = 0.0
                            if 0.145 <= uu <= 0.355 and 0.785 <= vv <= 0.995:
                                hvec = sun + np.array([0.0, 0.0, 1.0], dtype=np.float32)
                                hvec /= np.linalg.norm(hvec)
                                ndh = max(0.0, float(np.dot(nn, hvec)))
                                spec = (ndh ** 180.0) * 0.9
                            img[py_i, px_i] = col * (0.28 + 1.12 * ndl) + spec
        srgb = np.round(np.clip(srgb_from_linear(img), 0.0, 1.0) * 255.0).astype(np.uint8)
        strips.append(srgb)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    Image.fromarray(np.concatenate(strips, axis=1)).save(out_path)
    print(f"  [preview] saved {out_path} (left: +14 deg Idle tilt, mid: 0 deg level, right: -12 deg low-angle)")


def write_glb_with_eyeballs(src_g, src_bin, out_path: Path, attrs, indices, img_rgb_u8):
    """Writes a clean single-primitive GLB preserving 100% bit-exact nodes, 93-joint skeleton, IBMs, and animations."""
    chunks, views, accessors = [], [], []
    byte_len = 0

    def add_view(raw_bytes: bytes, target=None):
        nonlocal byte_len
        pad = (4 - (byte_len % 4)) % 4
        if pad:
            chunks.append(b'\x00' * pad)
            byte_len += pad
        off = byte_len
        chunks.append(raw_bytes)
        byte_len += len(raw_bytes)
        v = {'buffer': 0, 'byteOffset': off, 'byteLength': len(raw_bytes)}
        if target is not None:
            v['target'] = target
        views.append(v)
        return len(views) - 1

    def add_acc(arr: np.ndarray, gl_type: str, comp_type: int, target=None, bounds=False):
        arr = np.ascontiguousarray(arr)
        bv = add_view(arr.tobytes(), target)
        w = TYPE_WIDTH[gl_type]
        cnt = arr.size // w
        a = {'bufferView': bv, 'componentType': comp_type, 'count': int(cnt), 'type': gl_type}
        if bounds:
            flat = arr.reshape(cnt, w)
            a['min'] = [float(x) for x in flat.min(axis=0)]
            a['max'] = [float(x) for x in flat.max(axis=0)]
        accessors.append(a)
        return len(accessors) - 1

    copied = {}

    def copy_src_acc(old_i: int):
        if old_i in copied:
            return copied[old_i]
        sa = src_g['accessors'][old_i]
        arr = read_accessor(src_g, src_bin, old_i)
        ni = add_acc(arr, sa['type'], sa['componentType'], bounds=('min' in sa))
        copied[old_i] = ni
        return ni

    gl_attrs = {
        'POSITION': add_acc(attrs['POSITION'], 'VEC3', 5126, target=34962, bounds=True),
        'NORMAL': add_acc(attrs['NORMAL'], 'VEC3', 5126, target=34962),
        'TEXCOORD_0': add_acc(attrs['TEXCOORD_0'], 'VEC2', 5126, target=34962),
        'JOINTS_0': add_acc(attrs['JOINTS_0'], 'VEC4', 5121, target=34962),
        'WEIGHTS_0': add_acc(attrs['WEIGHTS_0'], 'VEC4', 5126, target=34962),
        '_REGION': add_acc(attrs['_REGION'], 'VEC4', 5121, target=34962),
    }
    if 'COLOR_0' in attrs:
        gl_attrs['COLOR_0'] = add_acc(attrs['COLOR_0'], 'VEC3', 5126, target=34962)
    idx_acc = add_acc(indices.astype(np.uint32), 'SCALAR', 5125, target=34963, bounds=True)

    skin0 = src_g['skins'][0]
    ibm_acc = copy_src_acc(skin0['inverseBindMatrices'])
    animations = []
    for anim in src_g.get('animations', []):
        animations.append({
            'name': anim['name'],
            'channels': anim['channels'],
            'samplers': [
                {
                    'input': copy_src_acc(s['input']),
                    'output': copy_src_acc(s['output']),
                    'interpolation': s.get('interpolation', 'LINEAR'),
                }
                for s in anim['samplers']
            ],
        })

    buf = io.BytesIO()
    Image.fromarray(img_rgb_u8).save(buf, format='PNG', optimize=False, compress_level=1)
    img_view = add_view(buf.getvalue())
    pad = (4 - (byte_len % 4)) % 4
    if pad:
        chunks.append(b'\x00' * pad)
        byte_len += pad

    out_json = {
        'asset': src_g.get('asset', {'version': '2.0'}),
        'scene': src_g.get('scene', 0),
        'scenes': src_g['scenes'],
        'nodes': src_g['nodes'],
        'meshes': [{
            'name': src_g['meshes'][0].get('name', 'body'),
            'primitives': [{'attributes': gl_attrs, 'indices': idx_acc, 'material': 0}],
        }],
        'materials': src_g.get('materials', [{
            'pbrMetallicRoughness': {'baseColorTexture': {'index': 0}, 'metallicFactor': 0.0, 'roughnessFactor': 0.85},
        }]),
        'textures': [{'source': 0, 'sampler': 0}],
        'samplers': [{'magFilter': 9729, 'minFilter': 9987, 'wrapS': 33071, 'wrapT': 33071}],
        'images': [{'bufferView': img_view, 'mimeType': 'image/png'}],
        'skins': [{'name': skin0.get('name', 'Armature'), 'joints': skin0['joints'], 'inverseBindMatrices': ibm_acc}],
        'animations': animations,
        'buffers': [{'byteLength': byte_len}],
        'bufferViews': views,
        'accessors': accessors,
        'extras': {**src_g.get('extras', {}), 'has3DEyeballs': True},
    }

    jbytes = json.dumps(out_json, separators=(',', ':')).encode('utf-8')
    jpad = (4 - (len(jbytes) % 4)) % 4
    jbytes += b' ' * jpad
    bin_bytes = b''.join(chunks)
    total = 12 + 8 + len(jbytes) + 8 + len(bin_bytes)
    header = struct.pack('<III', 0x46546C67, 2, total)
    jchunk = struct.pack('<II', len(jbytes), 0x4E4F534A) + jbytes
    bchunk = struct.pack('<II', len(bin_bytes), 0x004E4942) + bin_bytes
    out_path.write_bytes(header + jchunk + bchunk)
    print(f"  [write] {out_path} ({total / 1048576:.2f} MiB, verts={len(attrs['POSITION'])}, tris={len(indices)//3}, has3DEyeballs=True)")


def process_glb(in_path: Path, out_path: Path, iris_style='hazel', preview_path: Path = None, preview_only=False):
    print(f"Adding real 3D spherical eyeballs to {in_path.name} (iris={iris_style})...")
    g, bin_data = read_glb(in_path)
    if g.get('extras', {}).get('has3DEyeballs'):
        raise SystemExit(f"{in_path} already has has3DEyeballs=True; pass the pre-eyeball fitted GLB to avoid doubling eyeballs.")
    prim = g['meshes'][0]['primitives'][0]
    at = prim['attributes']
    pos = read_accessor(g, bin_data, at['POSITION']).astype(np.float32)
    nrm = read_accessor(g, bin_data, at['NORMAL']).astype(np.float32)
    uv = read_accessor(g, bin_data, at['TEXCOORD_0']).astype(np.float32)
    jnt = read_accessor(g, bin_data, at['JOINTS_0']).astype(np.uint8)
    wgt = read_accessor(g, bin_data, at['WEIGHTS_0']).astype(np.float32)
    reg = read_accessor(g, bin_data, at['_REGION']).astype(np.uint8)
    col0 = read_accessor(g, bin_data, at['COLOR_0']).astype(np.float32) if 'COLOR_0' in at else None
    idx = read_accessor(g, bin_data, prim['indices']).astype(np.uint32).ravel()

    bv = g['bufferViews'][g['images'][0]['bufferView']]
    im = Image.open(io.BytesIO(bin_data[bv.get('byteOffset', 0):bv.get('byteOffset', 0) + bv['byteLength']])).convert('RGB')
    img_u8 = np.asarray(im)
    H, W = img_u8.shape[:2]

    # Measure exact eyes BEFORE any UV strip compaction so colors match original UVs verbatim
    jpos = joint_rest_positions(g, bin_data)
    face_info = measure_eyes(pos, uv, img_u8, jpos)

    # Ensure bottom strip v_gl in [0.775, 1.00] is strictly clear of body/clothing UVs!
    max_v = float(uv[:, 1].max())
    if max_v > EYE_STRIP_TOP_GL - 0.002:
        scale_v = 0.765
        new_h = int(round(H * scale_v))
        print(f"  [uv-strip] existing max v_gl={max_v:.4f} overlaps eye strip -> compacting body UVs to [0..{scale_v}] ({W}x{new_h} Lanczos)")
        resized = np.asarray(im.resize((W, new_h), Image.LANCZOS))
        canvas = np.zeros((H, W, 3), dtype=np.uint8)
        canvas[:new_h, :, :] = resized
        canvas[new_h:, :, :] = resized[-1:, :, :]
        img_u8 = canvas
        uv = uv.copy()
        uv[:, 1] = np.clip(uv[:, 1] * scale_v, 0.0, scale_v)
    else:
        print(f"  [uv-strip] body UVs already reserve eye strip cleanly (max v_gl={max_v:.4f} <= {EYE_STRIP_TOP_GL:.3f}, zero resampling!)")

    # Sculpt smooth eyelid openings & recess inner palpebral socket strictly behind the 3D eyeball spheres
    pos_s, nrm_s = sculpt_sockets_and_lids(pos, nrm, idx, face_info)

    # Paint crisp procedural eyeball texture patch into the reserved bottom strip
    img_u8 = paint_eyeball_texture_patch(img_u8, iris_style=iris_style)

    # Build & append two symmetric 3D UV-sphere eyeballs (1,440 tris, skinned to `head`, _REGION=0)
    e_pos, e_nrm, e_uv, e_jnt, e_wgt, e_reg, e_idx = build_eyeball_mesh_arrays(face_info)
    base_n = len(pos_s)
    all_pos = np.concatenate([pos_s, e_pos], axis=0)
    all_nrm = np.concatenate([nrm_s, e_nrm], axis=0)
    all_uv = np.concatenate([uv, e_uv], axis=0)
    all_jnt = np.concatenate([jnt, e_jnt], axis=0)
    all_wgt = np.concatenate([wgt, e_wgt], axis=0)
    all_reg = np.concatenate([reg, e_reg], axis=0)
    all_idx = np.concatenate([idx, e_idx + base_n], axis=0)

    attrs = {
        'POSITION': all_pos, 'NORMAL': all_nrm, 'TEXCOORD_0': all_uv,
        'JOINTS_0': all_jnt, 'WEIGHTS_0': all_wgt, '_REGION': all_reg,
    }
    if col0 is not None:
        e_col0 = np.column_stack([e_uv[:, 0], e_uv[:, 1], np.full(len(e_pos), -10.0, dtype=np.float32)])
        attrs['COLOR_0'] = np.concatenate([col0, e_col0], axis=0)

    if preview_path is not None:
        render_preview(all_pos, all_nrm, all_uv, all_idx, img_u8, face_info, preview_path)

    if preview_only:
        return
    write_glb_with_eyeballs(g, bin_data, out_path, attrs, all_idx, img_u8)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('in_glb', type=Path)
    ap.add_argument('out_glb', type=Path, nargs='?', default=None)
    ap.add_argument('--iris', choices=('hazel', 'steel'), default='hazel')
    ap.add_argument('--preview', type=Path, default=None)
    ap.add_argument('--preview-only', action='store_true')
    args = ap.parse_args()
    out = args.out_glb or args.in_glb
    process_glb(args.in_glb, out, iris_style=args.iris, preview_path=args.preview, preview_only=args.preview_only)


if __name__ == '__main__':
    main()
