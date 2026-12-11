#!/usr/bin/env python3
# Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
"""Universal physical 3D openable mouth, teeth, tongue, oral cavity & facial weight pass for ANY
fitted Waterworld human GLB (AGENTS.md rules 1 & 3 — how we render ANY human is how we render ALL humans).

Runs after scripts/add-crew-eyeballs.py (which reserves the bottom UV strip v_gl in [0.775, 1.000]
with eyeballs in u in [0.130, 0.370], leaving u in [0.460, 0.960], v_gl in [0.790, 0.990] 100% free):
  1. Measures the exact anatomical 3D labial fissure curve y_seam(x) directly from the mesh geometry
     crease (local Z-minimum, normal Y sign flip + to -, dark fissure shadow) anchored to the
     skeleton's FACIAL_C_LipUpper / FACIAL_C_LipLower / FACIAL_{L,R}_LipCorner rest landmarks.
  2. Performs an exact geometric edge-split along y = y_seam(x) across the lip aperture (tapering
     cleanly to welded corner vertices at FACIAL_{L,R}_LipCorner) so ZERO triangles bridge the upper
     and lower lips and both parted rims are smooth continuous curves. Separates upper/lower rim
     copies by +/-0.18 mm in Y so downstream position-welding never re-merges the mouth closed.
  3. Rolls the parted lip rims softly inward and extrudes a deep watertight dark interior oral
     cavity (palate, inner cheeks, floor of mouth, rear throat) skinned smoothly between `head`
     and `FACIAL_C_Jaw` so wide speech/shouting never reveals gaps or see-through skull interiors.
  4. Constructs physical 3D upper & lower dental arches (sculpted teeth + gum collars, recessed
     safely behind the closed lip surface) and a physical 3D tongue inside the lower jaw.
  5. Paints crisp high-resolution teeth enamel, gumline, moist tongue, and deep oral mucosa into
     the reserved free UV strip u in [0.46, 0.96], v_gl in [0.79, 0.99] (zero touch to eyeballs
     or body/clothing texels).
  6. Re-skins the 3D eyeball spheres to FACIAL_L_Eye (slot 15) / FACIAL_R_Eye (slot 16) (removing
     eye-joint spill from eyelid skin), and authors clean C1-continuous facial weights across all
     13 FACIAL_* joints with STRICT ZERO jaw bleed onto the upper lip.
  7. Sets `extras.has3DMouth = true`.

Usage:
  python3 scripts/add-crew-mouths.py IN.glb [OUT.glb] [--preview=out.png] [--preview-only]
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

# Free UV sub-rectangles inside the reserved bottom strip v_gl in [0.775, 1.000]
# (Eyeballs occupy u in [0.130, 0.370], v_gl in [0.775, 1.000]).
MOUTH_U_MIN = 0.460
MOUTH_U_MAX = 0.960
MOUTH_V_MIN = 0.790
MOUTH_V_MAX = 0.990

TEETH_UV = (0.465, 0.640, 0.795, 0.985)   # u0, u1, v0, v1
TONGUE_UV = (0.655, 0.805, 0.795, 0.985)  # u0, u1, v0, v1
CAVITY_UV = (0.820, 0.955, 0.795, 0.985)  # u0, u1, v0, v1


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
        m = ibm_col.T
        out[name] = np.linalg.inv(m)[:3, 3].astype(np.float32)
    return out


def smoothstep(e0, e1, x):
    diff = e1 - e0
    denom = np.where(np.abs(diff) < 1e-7, 1e-7, diff)
    t = np.clip((x - e0) / denom, 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def measure_mouth(pos, nrm, uv, img_rgb_u8, jpos):
    """Measures exact 3D labial fissure curve y_seam(x) and front lip surface depth z_front(x)."""
    H, W = img_rgb_u8.shape[:2]
    lu = jpos['FACIAL_C_LipUpper']
    ll = jpos['FACIAL_C_LipLower']
    lc = jpos['FACIAL_L_LipCorner']
    rc = jpos['FACIAL_R_LipCorner']
    jaw = jpos['FACIAL_C_Jaw']

    x_mid = float(0.5 * (lc[0] + rc[0]))
    y_mid_prior = float(0.5 * (lu[1] + ll[1]))
    # Keep mouth slit slightly inside extreme bony corners so smile corners fold smoothly
    half_w = float(np.clip(0.5 * (lc[0] - rc[0]), 0.019, 0.032))
    z_corner = float(0.5 * (lc[2] + rc[2]))

    # Exclude 3D eyeball vertices
    not_eye = ~((uv[:, 0] >= 0.130) & (uv[:, 0] <= 0.370) & (uv[:, 1] >= 0.775))
    # Front face box around lips
    m_box = (
        not_eye
        & (np.abs(pos[:, 0] - x_mid) < half_w * 1.15)
        & (np.abs(pos[:, 1] - y_mid_prior) < 0.016)
        & (pos[:, 2] > z_corner - 0.018)
        & (nrm[:, 2] > 0.10)
    )
    mp = pos[m_box]
    mn = nrm[m_box]
    muv = uv[m_box]
    ux = np.clip((muv[:, 0] * W).astype(np.int32), 0, W - 1)
    vy = np.clip((muv[:, 1] * H).astype(np.int32), 0, H - 1)
    rgb = linear_from_srgb(img_rgb_u8[vy, ux].astype(np.float32) / 255.0)
    luma = rgb @ np.array([0.299, 0.587, 0.114], dtype=np.float32)

    # Sample 9 X-stations across [-0.82*half_w, +0.82*half_w] to locate exact labial fissure crease!
    u_samples, y_samples, w_samples, z_samples = [], [], [], []
    n_bins = 9
    for bi in range(n_bins):
        u_t = -0.80 + 1.60 * (bi / (n_bins - 1))
        xc = x_mid + u_t * half_w
        bm = np.abs(mp[:, 0] - xc) < max(0.0032, half_w * 0.18)
        if bm.sum() < 12:
            continue
        bp = mp[bm]
        bn = mn[bm]
        bl = luma[bm]
        # Evaluate candidate Y values on 0.4 mm grid around y_mid_prior
        ys_grid = np.linspace(y_mid_prior - 0.0055, y_mid_prior + 0.0065, 31)
        z_local_hi = float(np.percentile(bp[:, 2], 92))
        best_s = -1e9
        best_y = y_mid_prior
        best_z = float(np.median(bp[:, 2]))
        for yc in ys_grid:
            dy = bp[:, 1] - yc
            band = np.abs(dy) < 0.0016
            above = (dy > 0.0008) & (dy < 0.0042)
            below = (dy < -0.0008) & (dy > -0.0042)
            if band.sum() < 2 or above.sum() < 2 or below.sum() < 2:
                continue
            z_band = float(np.median(bp[band, 2]))
            z_ab = float(np.median(bp[above, 2]))
            z_bl = float(np.median(bp[below, 2]))
            # Crease depth: lip protrudes above and below the fissure!
            crease_depth = 0.5 * (z_ab + z_bl) - z_band
            # Normal flip: lower lip faces UP (ny > 0), upper lip bottom faces DOWN (ny < 0)!
            ny_ab = float(np.median(bn[above, 1]))
            ny_bl = float(np.median(bn[below, 1]))
            ny_flip = (ny_bl - ny_ab)
            # Dark fissure line in texture
            l_band = float(np.percentile(bl[band], 35))
            l_surr = 0.5 * (float(np.median(bl[above])) + float(np.median(bl[below])))
            dark_dip = l_surr - l_band
            # Mild prior keeping seam close to anatomical midline
            prior = -18.0 * ((yc - (y_mid_prior + 0.0015)) ** 2)
            score = crease_depth * 320.0 + ny_flip * 1.15 + dark_dip * 2.4 + prior
            if score > best_s:
                best_s = score
                best_y = float(yc)
                best_z = z_band
        u_samples.append(u_t)
        y_samples.append(best_y)
        z_samples.append(best_z)
        # Weight center samples higher so corners stay smooth and symmetric
        w_samples.append(1.0 - 0.35 * (u_t * u_t))

    # Fit smooth symmetric quadratic y_seam(u) = c0 + c2 * u^2 (real closed mouth is bilaterally symmetric!)
    if len(u_samples) >= 3:
        ua = np.array(u_samples, dtype=np.float64)
        ya = np.array(y_samples, dtype=np.float64)
        wa = np.array(w_samples, dtype=np.float64)
        # Fit c0 + c1*u + c2*u^2 with heavy regularization on asymmetry c1 and curvature c2
        A = np.column_stack([np.ones_like(ua), ua, ua * ua])
        Wmat = np.diag(wa)
        reg_m = np.diag([0.0, 2.5, 0.8])
        coef = np.linalg.solve(A.T @ Wmat @ A + reg_m, A.T @ Wmat @ ya)
        c0 = float(np.clip(coef[0], y_mid_prior - 0.004, y_mid_prior + 0.005))
        c1 = float(np.clip(coef[1], -0.0015, 0.0015))
        c2 = float(np.clip(coef[2], -0.0035, 0.0040))
    else:
        c0, c1, c2 = y_mid_prior + 0.0015, 0.0, 0.0

    # Measure front Z surface profile along the lip curve (both center lip peak and corner depth)
    center_m = (np.abs(mp[:, 0] - x_mid) < 0.007) & (np.abs(mp[:, 1] - c0) < 0.005)
    z_center_front = float(np.percentile(mp[center_m, 2], 80)) if center_m.any() else float(np.percentile(mp[:, 2], 80))
    z_center_crease = float(np.percentile(mp[center_m, 2], 25)) if center_m.any() else z_center_front - 0.003
    corner_m = (np.abs(np.abs(mp[:, 0] - x_mid) - half_w * 0.88) < 0.006) & (np.abs(mp[:, 1] - (c0 + c2 * 0.78)) < 0.006)
    z_corner_surf = float(np.median(mp[corner_m, 2])) if corner_m.any() else z_center_front - 0.012
    # Guarantee z_corner_surf < z_center_front (anatomical mouth curvature wraps back toward cheeks)
    z_corner_surf = min(z_corner_surf, z_center_front - 0.006)

    # Measure actual mouth opening half-width (slightly inside bony corners so slit terminates inside red/corner dimple)
    open_half_w = float(np.clip(half_w * 0.94, 0.0185, 0.0295))

    def y_seam_fn(x):
        u = np.clip((x - x_mid) / open_half_w, -1.2, 1.2)
        return c0 + c1 * u + c2 * (u * u)

    def z_arch_fn(x):
        u = np.clip((x - x_mid) / open_half_w, -1.2, 1.2)
        return z_center_crease - (z_center_crease - z_corner_surf) * (u * u)

    print(
        f"  [mouth] x_mid={x_mid:+.4f} y_seam0={c0:.4f} (prior={y_mid_prior:.4f}, c2={c2*1000:+.2f}mm) "
        f"open_half_w={open_half_w*1000:.1f}mm z_front={z_center_front:.4f} z_crease={z_center_crease:.4f} z_corner={z_corner_surf:.4f}"
    )
    return {
        'x_mid': x_mid,
        'y_seam0': c0,
        'c1': c1,
        'c2': c2,
        'half_w': half_w,
        'open_half_w': open_half_w,
        'z_front': z_center_front,
        'z_crease': z_center_crease,
        'z_corner': z_corner_surf,
        'y_seam': y_seam_fn,
        'z_arch': z_arch_fn,
        'jpos': jpos,
    }


def split_lip_seam(pos, nrm, uv, jnt, wgt, reg, col0, idx, minfo):
    """Topologically cuts the closed lip seam cleanly along y = y_seam(x) for |x - x_mid| < open_half_w,
    interpolating exact split vertices on crossing edges and separating upper & lower lip rims so
    ZERO triangles bridge upper and lower lips. Returns updated mesh arrays + ordered upper/lower rim
    vertex chains (from right corner -X to left corner +X)."""
    tris = idx.reshape(-1, 3)
    x_mid = minfo['x_mid']
    hw = minfo['open_half_w']
    y_seam_fn = minfo['y_seam']
    z_arch_fn = minfo['z_arch']

    # Identify front-of-mouth vertices eligible for lip cut (never touch eyeballs, back of head, or ears!)
    not_eye = ~((uv[:, 0] >= 0.130) & (uv[:, 0] <= 0.370) & (uv[:, 1] >= 0.775))
    y_curve = y_seam_fn(pos[:, 0])
    z_curve = z_arch_fn(pos[:, 0])
    s_val = pos[:, 1] - y_curve  # >0 upper lip, <0 lower lip

    in_slit_zone = (
        not_eye
        & (np.abs(pos[:, 0] - x_mid) < hw)
        & (np.abs(s_val) < 0.011)
        & (pos[:, 2] > z_curve - 0.014)
        & (nrm[:, 2] > -0.25)
    )

    # Slight nudge for any vertex landing almost exactly on s == 0 so edge intersections stay clean
    s_safe = s_val.copy()
    near_zero = in_slit_zone & (np.abs(s_safe) < 1e-5)
    s_safe[near_zero] = np.where(s_safe[near_zero] >= 0.0, 1e-5, -1e-5)

    # Triangles whose vertices all lie in the mouth front region and span s_safe == 0
    tri_in = in_slit_zone[tris].any(axis=1) & (
        (np.abs(pos[tris, 0] - x_mid).mean(axis=1) < hw)
        & (np.abs(s_safe[tris]).max(axis=1) < 0.014)
        & (pos[tris, 2].min(axis=1) > z_curve[tris].min(axis=1) - 0.016)
    )
    tri_s = s_safe[tris]
    cross_mask = tri_in & (tri_s.min(axis=1) < 0.0) & (tri_s.max(axis=1) > 0.0)
    cross_ids = np.nonzero(cross_mask)[0]

    # Dynamic lists for new interpolated vertices (upper rim copy + lower rim copy per cut edge)
    new_pos, new_nrm, new_uv, new_jnt, new_wgt, new_reg = [], [], [], [], [], []
    new_col0 = [] if col0 is not None else None
    base_n = len(pos)
    edge_cache = {}  # (min(a,b), max(a,b)) -> (u_vert_idx, l_vert_idx)

    # Track directed boundary edges along upper rim (u_b -> u_a) and lower rim (l_a -> l_b)
    upper_edges = []
    lower_edges = []

    def get_cut_verts(va, vb):
        key = (va, vb) if va < vb else (vb, va)
        if key in edge_cache:
            return edge_cache[key]
        sa = float(s_safe[va])
        sb = float(s_safe[vb])
        t = float(np.clip(-sa / (sb - sa), 0.05, 0.95))
        p = (1.0 - t) * pos[va] + t * pos[vb]
        # Snap Y right onto exact smooth y_seam(x)
        p[1] = float(y_seam_fn(p[0]))
        n = (1.0 - t) * nrm[va] + t * nrm[vb]
        nl = float(np.linalg.norm(n))
        n = n / max(nl, 1e-6)
        u_tex = (1.0 - t) * uv[va] + t * uv[vb]
        # Taper micro-separation to 0 near corners so corners meet smoothly!
        u_frac = abs(float(p[0]) - x_mid) / hw
        gap = 0.00022 * float(max(0.0, 1.0 - u_frac * u_frac))

        # Copy 1: upper lip rim vertex (micro-nudged +gap in Y so Meshopt never re-welds it to lower lip!)
        u_idx = base_n + len(new_pos)
        pu = p.copy()
        pu[1] += gap
        new_pos.append(pu)
        new_nrm.append(n.copy())
        new_uv.append(u_tex.copy())
        new_jnt.append(jnt[va].copy() if sa > 0 else jnt[vb].copy())
        new_wgt.append(wgt[va].copy() if sa > 0 else wgt[vb].copy())
        new_reg.append(reg[va].copy() if sa > 0 else reg[vb].copy())
        if new_col0 is not None:
            new_col0.append((1.0 - t) * col0[va] + t * col0[vb])

        # Copy 2: lower lip rim vertex (micro-nudged -gap in Y!)
        l_idx = base_n + len(new_pos)
        pl = p.copy()
        pl[1] -= gap
        new_pos.append(pl)
        new_nrm.append(n.copy())
        new_uv.append(u_tex.copy())
        new_jnt.append(jnt[va].copy() if sa < 0 else jnt[vb].copy())
        new_wgt.append(wgt[va].copy() if sa < 0 else wgt[vb].copy())
        new_reg.append(reg[va].copy() if sa < 0 else reg[vb].copy())
        if new_col0 is not None:
            new_col0.append((1.0 - t) * col0[va] + t * col0[vb])

        edge_cache[key] = (u_idx, l_idx)
        return u_idx, l_idx

    keep_tris = tris[~cross_mask].tolist()
    cut_tris_added = 0
    for ti in cross_ids:
        a, b, c = int(tris[ti, 0]), int(tris[ti, 1]), int(tris[ti, 2])
        sa, sb, sc = float(s_safe[a]), float(s_safe[b]), float(s_safe[c])
        # Cyclically rotate (v0, v1, v2) so v0 is the LONE vertex on its side of s = 0, preserving CCW winding!
        if (sa > 0) != (sb > 0) and (sa > 0) != (sc > 0):
            v0, v1, v2, s0 = a, b, c, sa
        elif (sb > 0) != (sa > 0) and (sb > 0) != (sc > 0):
            v0, v1, v2, s0 = b, c, a, sb
        else:
            v0, v1, v2, s0 = c, a, b, sc

        u01, l01 = get_cut_verts(v0, v1)
        u02, l02 = get_cut_verts(v0, v2)
        if s0 > 0.0:
            # v0 is UPPER, (v1, v2) are LOWER
            keep_tris.append([v0, u01, u02])
            keep_tris.append([l01, v1, v2])
            keep_tris.append([l01, v2, l02])
            upper_edges.append((u01, u02))
            lower_edges.append((l02, l01))
        else:
            # v0 is LOWER, (v1, v2) are UPPER
            keep_tris.append([v0, l01, l02])
            keep_tris.append([u01, v1, v2])
            keep_tris.append([u01, v2, u02])
            lower_edges.append((l01, l02))
            upper_edges.append((u02, u01))
        cut_tris_added += 3

    # Assemble combined arrays
    if new_pos:
        out_pos = np.concatenate([pos, np.array(new_pos, dtype=np.float32)], axis=0)
        out_nrm = np.concatenate([nrm, np.array(new_nrm, dtype=np.float32)], axis=0)
        out_uv = np.concatenate([uv, np.array(new_uv, dtype=np.float32)], axis=0)
        out_jnt = np.concatenate([jnt, np.array(new_jnt, dtype=np.uint8)], axis=0)
        out_wgt = np.concatenate([wgt, np.array(new_wgt, dtype=np.float32)], axis=0)
        out_reg = np.concatenate([reg, np.array(new_reg, dtype=np.uint8)], axis=0)
        out_col0 = np.concatenate([col0, np.array(new_col0, dtype=np.float32)], axis=0) if col0 is not None else None
    else:
        out_pos, out_nrm, out_uv, out_jnt, out_wgt, out_reg, out_col0 = (
            pos.copy(), nrm.copy(), uv.copy(), jnt.copy(), wgt.copy(), reg.copy(), col0.copy() if col0 is not None else None
        )
    out_idx = np.array(keep_tris, dtype=np.uint32).ravel()

    # Collect unique upper and lower rim vertices sorted left-to-right (from -X right corner to +X left corner)
    u_verts = sorted(set(v for e in upper_edges for v in e), key=lambda vi: float(out_pos[vi, 0]))
    l_verts = sorted(set(v for e in lower_edges for v in e), key=lambda vi: float(out_pos[vi, 0]))

    print(
        f"  [lip-split] split {len(cross_ids)} bridging tris -> {cut_tris_added} clean tris, "
        f"upper_rim={len(u_verts)} verts, lower_rim={len(l_verts)} verts"
    )
    return out_pos, out_nrm, out_uv, out_jnt, out_wgt, out_reg, out_col0, out_idx, upper_edges, lower_edges


def build_oral_cavity_teeth_tongue(pos, nrm, uv, upper_edges, lower_edges, minfo):
    """Builds:
      1. Soft inward lip roll + deep watertight dark oral cavity stitched seamlessly to the parted
         upper & lower lip rims (so opening the jaw never reveals any crack or background!).
      2. Physical 3D upper dental arch (sculpted teeth + gum collar), skinned 100% to `head`.
      3. Physical 3D lower dental arch (sculpted teeth + gum collar), skinned 100% to `FACIAL_C_Jaw`.
      4. Physical 3D tongue resting inside the lower dental arch, skinned 100% to `FACIAL_C_Jaw`.
    """
    head_slot = JOINT_INDEX['head']
    jaw_slot = JOINT_INDEX['FACIAL_C_Jaw']
    lip_u_slot = JOINT_INDEX['FACIAL_C_LipUpper']
    lip_l_slot = JOINT_INDEX['FACIAL_C_LipLower']

    x_mid = minfo['x_mid']
    y0 = minfo['y_seam0']
    hw = minfo['open_half_w']
    z_front = minfo['z_front']
    z_crease = minfo['z_crease']
    z_corner = minfo['z_corner']

    # Build a clean ordered mouth rim loop of N_LOOP=32 points around the elliptical lip aperture:
    # We stitch directly to EVERY real split rim edge (`upper_edges`, `lower_edges`) via an inward
    # lip-roll skirt that converges smoothly onto a deep watertight oral cavity sleeve!
    add_pos, add_nrm, add_uv, add_jnt, add_wgt, add_reg, add_idx = [], [], [], [], [], [], []
    base_n = len(pos)

    def push_v(p, n, u_t, j0, w0, j1=head_slot, w1=0.0):
        vi = base_n + len(add_pos)
        add_pos.append(p)
        nl = math.sqrt(n[0] * n[0] + n[1] * n[1] + n[2] * n[2])
        add_nrm.append((n[0] / max(nl, 1e-6), n[1] / max(nl, 1e-6), n[2] / max(nl, 1e-6)))
        add_uv.append(u_t)
        if w1 > 1e-5:
            s = w0 + w1
            add_jnt.append((j0, j1, 0, 0))
            add_wgt.append((w0 / s, w1 / s, 0.0, 0.0))
        else:
            add_jnt.append((j0, 0, 0, 0))
            add_wgt.append((1.0, 0.0, 0.0, 0.0))
        add_reg.append((0, 0, 0, 0))  # _REGION = 0 (un-dyed oral/teeth/tongue material!)
        return vi

    cav_u0, cav_u1, cav_v0, cav_v1 = CAVITY_UV
    # Ring depths stepping inward from parted lip rims into dark oral cavity & closing at back of throat
    # Each lip rim edge (a, b) extrudes 4 rings inward into a sealed dark back wall so there is ZERO gap
    # regardless of rim vertex count or topology!
    z_back = z_crease - 0.044

    # Map every rim vertex (upper or lower) to a chain of 4 inward-rolled cavity vertices + 1 rear throat center
    throat_upper = push_v(
        (x_mid, y0 + 0.011, z_back),
        (0.0, 0.0, 1.0),
        (0.5 * (cav_u0 + cav_u1), cav_v1 - 0.01),
        head_slot, 1.0,
    )
    throat_lower = push_v(
        (x_mid, y0 - 0.011, z_back),
        (0.0, 0.0, 1.0),
        (0.5 * (cav_u0 + cav_u1), cav_v1 - 0.01),
        jaw_slot, 0.65, head_slot, 0.35,
    )

    def build_rim_skirt(edges, is_upper):
        rim_map = {}
        sgn = +1.0 if is_upper else -1.0
        lip_j = head_slot if is_upper else jaw_slot
        lip_sec = lip_u_slot if is_upper else lip_l_slot

        def get_chain(vi):
            if vi in rim_map:
                return rim_map[vi]
            p0 = pos[vi]
            x, y, z = float(p0[0]), float(p0[1]), float(p0[2])
            u_norm = float(np.clip((x - x_mid) / hw, -1.0, 1.0))
            au = abs(u_norm)
            c_fade = max(0.0, 1.0 - u_norm * u_norm)
            # Corner-convergent jaw + corner-pull share matching refine_facial_weights verbatim so the inner
            # cavity skirt pinches cleanly to 0 jaw / high corner weight at both commissures (smooth oval)!
            cor_j = JOINT_INDEX['FACIAL_L_LipCorner'] if u_norm >= 0.0 else JOINT_INDEX['FACIAL_R_LipCorner']
            cor_w = 0.78 * float(smoothstep(0.45, 0.98, au))
            if is_upper:
                rim_jaw_w = 0.0
            else:
                # Broad flat-bottomed U-arch matching real bony mandible (never a pointy V in the center!)
                rim_jaw_w = max(0.0, (1.0 - (au ** 2.6)) * (1.0 - 0.80 * cor_w))
            specs = [
                (x, y + sgn * 0.0005 * c_fade, z - 0.0012, (0.0, -sgn * 0.7, 0.7), cav_v0 + 0.08 * (cav_v1 - cav_v0)),
                (x, y + sgn * 0.0032 * (0.20 + 0.80 * c_fade), z - 0.0052, (0.0, -sgn * 0.9, 0.4), cav_v0 + 0.28 * (cav_v1 - cav_v0)),
                (x_mid + (x - x_mid) * 1.10, y + sgn * (0.0145 * (0.20 + 0.80 * c_fade)), z - 0.018, (-(x - x_mid) * 8.0, -sgn * 0.95, 0.25), cav_v0 + 0.62 * (cav_v1 - cav_v0)),
                (x_mid + (x - x_mid) * 0.82, y + sgn * (0.0140 * (0.30 + 0.70 * c_fade)), z_back + 0.004, (-(x - x_mid) * 10.0, -sgn * 0.5, 0.85), cav_v0 + 0.92 * (cav_v1 - cav_v0)),
            ]
            chain = [vi]
            for ri, (rx, ry, rz, rn, rv) in enumerate(specs):
                ru = cav_u0 + (0.5 + 0.42 * u_norm) * (cav_u1 - cav_u0)
                if is_upper:
                    cw = cor_w * (1.0 if ri == 0 else (0.55 if ri == 1 else 0.0))
                    v_new = push_v((rx, ry, rz), rn, (ru, rv), head_slot, 1.0 - cw, cor_j, cw)
                else:
                    jw = rim_jaw_w * (1.0 if ri < 3 else 0.70)
                    cw = cor_w * (1.0 if ri == 0 else (0.55 if ri == 1 else 0.0))
                    if cw > jw and cw > 0.05:
                        v_new = push_v((rx, ry, rz), rn, (ru, rv), cor_j, cw, head_slot, 1.0 - cw)
                    else:
                        v_new = push_v((rx, ry, rz), rn, (ru, rv), jaw_slot, jw, head_slot, 1.0 - jw)
                chain.append(v_new)
            rim_map[vi] = chain
            return chain

        for a, b in edges:
            ca = get_chain(a)
            cb = get_chain(b)
            # Stitch quad strip along the 4 inward rings (facing INWARD into the mouth!)
            for k in range(len(ca) - 1):
                a0, a1 = ca[k], ca[k + 1]
                b0, b1 = cb[k], cb[k + 1]
                # Original edge (a, b) runs along boundary of face mesh; reversing (a0, b0, b1) keeps manifold orientation!
                add_idx.extend([a0, b0, b1, a0, b1, a1])
            # Seal rear ring to throat center cap
            t_cap = throat_upper if is_upper else throat_lower
            add_idx.extend([ca[-1], cb[-1], t_cap])

        return rim_map

    u_chains = build_rim_skirt(upper_edges, True)
    l_chains = build_rim_skirt(lower_edges, False)

    # Also stitch the two lateral cheek walls connecting upper & lower cavity skirts at left & right extremes
    # so even if a mouth opens wide and is viewed from 60 deg side angle, the inner cheeks are 100% solid!
    if u_chains and l_chains:
        u_sorted = sorted(u_chains.keys(), key=lambda vi: float(pos[vi, 0]))
        l_sorted = sorted(l_chains.keys(), key=lambda vi: float(pos[vi, 0]))
        for u_end, l_end, flip in ((u_sorted[0], l_sorted[0], False), (u_sorted[-1], l_sorted[-1], True)):
            cu = u_chains[u_end]
            cl = l_chains[l_end]
            for k in range(len(cu) - 1):
                if not flip:
                    add_idx.extend([cu[k], cu[k + 1], cl[k + 1], cu[k], cl[k + 1], cl[k]])
                else:
                    add_idx.extend([cu[k], cl[k + 1], cu[k + 1], cu[k], cl[k], cl[k + 1]])
            if not flip:
                add_idx.extend([cu[-1], throat_upper, throat_lower, cu[-1], throat_lower, cl[-1]])
            else:
                add_idx.extend([cu[-1], throat_lower, throat_upper, cu[-1], cl[-1], throat_lower])

    # ---- 2. PHYSICAL 3D UPPER & LOWER DENTAL ARCHES (TEETH + GUMS) ----
    tu0, tu1, tv0, tv1 = TEETH_UV

    def build_dental_arch(is_upper):
        """Builds a solid closed curved U-arch of teeth + gum base recessed cleanly behind the lips."""
        sgn = +1.0 if is_upper else -1.0
        joint = head_slot if is_upper else jaw_slot
        # Anatomical dental arch sits cleanly inside mouth width (buccal corridor shadow at corners!)
        rx = hw * (0.72 if is_upper else 0.66)
        rz_depth = 0.023 if is_upper else 0.021
        # Safely recessed 4.4 mm behind closed lip crease (zero poke-through at rest!);
        # lower teeth sit 1.8 mm behind upper teeth (natural anatomical overbite).
        z_apex = min(z_front - 0.0068, z_crease - 0.0042) - (0.0 if is_upper else 0.0018)
        # Anatomically, upper central incisor biting edge rests ~2.0 mm BELOW the closed labial fissure
        # (tucked behind lower lip), so even a modest smile or speech reveals clean curved upper enamel!
        y_edge = y0 + (-0.0020 if is_upper else -0.0038)
        tooth_h = 0.0086 if is_upper else 0.0072
        gum_h = 0.0065
        thick = 0.0036  # physical front-to-back tooth arch thickness (3.6 mm)

        n_u = 28  # 28 columns across horseshoe -> 10 sculpted visible teeth
        prof = [
            (tooth_h + gum_h, -0.0006, 0.04, (0.0, sgn * 0.25, 0.96)),   # outer gum root
            (tooth_h,          0.0002, 0.36, (0.0, sgn * 0.05, 0.99)),   # outer gumline
            (tooth_h * 0.45,   0.0006, 0.68, (0.0, 0.0, 1.0)),           # outer enamel bulge
            (0.0,             -0.0002, 0.96, (0.0, -sgn * 0.35, 0.92)),  # biting edge front
            (0.0,             -thick,  0.96, (0.0, -sgn * 0.85, -0.50)), # biting edge back
            (tooth_h + gum_h, -thick,  0.10, (0.0, sgn * 0.15, -0.98)),  # inner gum root
        ]

        grid = []
        for iu in range(n_u + 1):
            frac = iu / n_u  # 0..1 from right molar (-X) to left molar (+X)
            ang = -math.pi * 0.48 + frac * (math.pi * 0.96)
            sa = math.sin(ang)
            ca = math.cos(ang)
            cx = x_mid + rx * sa
            cz = z_apex - rz_depth * (1.0 - ca)
            nx_out = sa
            nz_out = ca
            nlen = math.hypot(nx_out, nz_out)
            nx_out /= nlen
            nz_out /= nlen

            # Subtle sculptural tooth-scallop wave (10 teeth across arch) so incisors/canines catch real light!
            tooth_phase = frac * 10.0 * math.pi
            scallop = 0.00038 * abs(math.sin(tooth_phase))
            # Gentle smile-arc curvature: central incisors reach slightly lower, curving upward toward premolars
            smile_arc = (0.0022 * (sa * sa)) if is_upper else (0.0014 * (sa * sa))
            incisor_curve = 1.0 - 0.16 * (sa * sa)

            col_v = []
            u_tex = tu0 + (0.04 + 0.92 * frac) * (tu1 - tu0)
            for h_off, rad_off, vt_frac, (_, ny_p, nz_p) in prof:
                r_total = rad_off + (scallop if rad_off >= 0.0 else 0.0)
                px = cx + nx_out * r_total
                pz = cz + nz_out * r_total
                py = y_edge + smile_arc + sgn * (h_off * incisor_curve)
                nx = nx_out * nz_p
                nz = nz_out * nz_p
                ny = ny_p
                v_tex = tv0 + vt_frac * (tv1 - tv0)
                col_v.append(push_v((px, py, pz), (nx, ny, nz), (u_tex, v_tex), joint, 1.0))
            grid.append(col_v)

        n_p = len(prof)
        for iu in range(n_u):
            for ip in range(n_p):
                ip_n = (ip + 1) % n_p
                a = grid[iu][ip]
                b = grid[iu + 1][ip]
                c = grid[iu + 1][ip_n]
                d = grid[iu][ip_n]
                if is_upper:
                    add_idx.extend([a, b, d, b, c, d])
                else:
                    add_idx.extend([a, d, b, b, d, c])
        # Cap molar ends cleanly
        for end_i, flip in ((0, is_upper), (n_u, not is_upper)):
            ring = grid[end_i]
            for ip in range(1, n_p - 1):
                if not flip:
                    add_idx.extend([ring[0], ring[ip], ring[ip + 1]])
                else:
                    add_idx.extend([ring[0], ring[ip + 1], ring[ip]])

    build_dental_arch(True)
    build_dental_arch(False)

    # ---- 3. PHYSICAL 3D TONGUE (skinned to FACIAL_C_Jaw) ----
    tgu0, tgu1, tgv0, tgv1 = TONGUE_UV
    tg_rx = hw * 0.56
    tg_len = 0.032
    tg_z_tip = min(z_front - 0.011, z_crease - 0.008)
    tg_y_base = y0 - 0.0072
    tg_rows = 8
    tg_cols = 10
    tg_grid = []
    for ir in range(tg_rows + 1):
        v_f = ir / tg_rows  # 0 = anterior tip, 1 = posterior root
        # Teardrop width narrows cleanly at tip
        w_f = math.sin(min(1.0, v_f * 1.15 + 0.08) * math.pi * 0.55)
        z_r = tg_z_tip - v_f * tg_len
        # Tongue arches gently upward in the middle then slopes down toward throat
        arch_y = 0.0048 * math.sin(v_f * math.pi * 0.85)
        row_v = []
        for ic in range(tg_cols + 1):
            u_f = ic / tg_cols  # 0..1 left-to-right
            ux_c = (u_f - 0.5) * 2.0  # -1..+1
            px = x_mid + ux_c * tg_rx * w_f
            # Rounded cushion cross-section with subtle median sulcus groove down center!
            dome = math.sqrt(max(0.0, 1.0 - ux_c * ux_c))
            sulcus = -0.0008 * math.exp(-((ux_c / 0.22) ** 2)) * (1.0 - v_f * 0.5)
            py = tg_y_base + (arch_y + 0.0042 * dome + sulcus) * (0.35 + 0.65 * w_f)
            pz = z_r - 0.0030 * (ux_c * ux_c) * (1.0 - v_f)
            nx = ux_c * 0.45
            ny = 0.88
            nz = 0.15 * (1.0 - v_f * 1.6)
            u_tex = tgu0 + (0.08 + 0.84 * u_f) * (tgu1 - tgu0)
            v_tex = tgv0 + (0.06 + 0.88 * v_f) * (tgv1 - tgv0)
            jaw_w = 1.0 - 0.25 * (v_f * v_f)
            row_v.append(push_v((px, py, pz), (nx, ny, nz), (u_tex, v_tex), jaw_slot, jaw_w, head_slot, 1.0 - jaw_w))
        tg_grid.append(row_v)

    for ir in range(tg_rows):
        for ic in range(tg_cols):
            a = tg_grid[ir][ic]
            b = tg_grid[ir][ic + 1]
            c = tg_grid[ir + 1][ic + 1]
            d = tg_grid[ir + 1][ic]
            add_idx.extend([a, b, d, b, c, d])

    print(
        f"  [oral-parts] built oral cavity + upper/lower teeth + tongue: +{len(add_pos)} verts, +{len(add_idx)//3} tris"
    )
    return (
        np.array(add_pos, dtype=np.float32),
        np.array(add_nrm, dtype=np.float32),
        np.array(add_uv, dtype=np.float32),
        np.array(add_jnt, dtype=np.uint8),
        np.array(add_wgt, dtype=np.float32),
        np.array(add_reg, dtype=np.uint8),
        np.array(add_idx, dtype=np.uint32),
    )


def paint_mouth_texture_patch(rgb_srgb_u8):
    """Paints realistic 1550 teeth enamel + gums, moist coral-rose tongue, and deep shaded oral mucosa
    into the unused right half of the reserved bottom UV strip u in [0.46, 0.96], v_gl in [0.79, 0.99].
    Never modifies body/clothing texels (v_gl <= 0.765) or eyeball texels (u <= 0.370)."""
    out = rgb_srgb_u8.copy()
    H, W = out.shape[:2]

    def paint_rect(rect, fn):
        u0, u1, v0, v1 = rect
        x0 = max(0, int(math.floor(u0 * W)) - 4)
        x1 = min(W, int(math.ceil(u1 * W)) + 4)
        y0 = max(0, int(math.floor(v0 * H)) - 4)
        y1 = min(H, int(math.ceil(v1 * H)) + 4)
        yy, xx = np.mgrid[y0:y1, x0:x1].astype(np.float32)
        u_local = np.clip(((xx + 0.5) / W - u0) / max(1e-6, u1 - u0), 0.0, 1.0)
        v_local = np.clip(((yy + 0.5) / H - v0) / max(1e-6, v1 - v0), 0.0, 1.0)
        col_lin = fn(u_local, v_local)
        out[y0:y1, x0:x1, :] = np.round(np.clip(srgb_from_linear(col_lin), 0.0, 1.0) * 255.0).astype(np.uint8)

    # 1. TEETH + GUMS (v_local: 0 = gum root, 0.36 = scalloped gumline, 1.0 = incisal biting edge)
    def teeth_fn(u, v):
        # 10 natural teeth across the dental arch (slightly wider central incisors!)
        u_c = (u - 0.5) * 2.0  # -1..+1
        tooth_coord = u * 10.0
        tooth_f = tooth_coord - np.floor(tooth_coord)
        # Subtle inter-dental dark crevice line between adjacent teeth
        seam_d = np.minimum(tooth_f, 1.0 - tooth_f)
        inter_dental = 1.0 - np.clip(seam_d / 0.11, 0.0, 1.0)
        inter_dental = inter_dental * inter_dental
        # Scalloped gum margin dipping slightly down between teeth
        gum_edge = 0.35 + 0.055 * (1.0 - np.sin(tooth_f * math.pi))
        is_tooth = smoothstep(gum_edge - 0.035, gum_edge + 0.035, v)

        # Natural grounded 1550 ivory enamel (warm cream-ivory ~0.78 sRGB, natural not neon!)
        enamel_base = linear_from_srgb(np.array([0.81, 0.77, 0.68], dtype=np.float32))[None, None, :]
        enamel_root = linear_from_srgb(np.array([0.67, 0.61, 0.51], dtype=np.float32))[None, None, :]
        # Gently cooler/brighter near biting tip, warmer near gumline
        t_tip = smoothstep(0.36, 0.90, v)[..., None]
        tooth_col = enamel_root * (1.0 - t_tip) + enamel_base * t_tip
        # Darken posterior molars smoothly into the dark buccal corridor
        molar_ao = (1.0 - 0.68 * (u_c * u_c))[..., None]
        tooth_col = tooth_col * molar_ao * (1.0 - 0.48 * inter_dental[..., None])

        # Natural moist dusky rose gums
        gum_base = linear_from_srgb(np.array([0.46, 0.21, 0.20], dtype=np.float32))[None, None, :]
        gum_deep = linear_from_srgb(np.array([0.28, 0.11, 0.11], dtype=np.float32))[None, None, :]
        gum_t = smoothstep(0.0, 0.36, v)[..., None]
        gum_col = (gum_deep * (1.0 - gum_t) + gum_base * gum_t) * (0.75 + 0.25 * molar_ao)

        return gum_col * (1.0 - is_tooth[..., None]) + tooth_col * is_tooth[..., None]

    # 2. TONGUE (moist muted rose-coral with subtle papilla grain & posterior oral shadow)
    def tongue_fn(u, v):
        u_c = (u - 0.5) * 2.0
        tip_col = linear_from_srgb(np.array([0.48, 0.22, 0.21], dtype=np.float32))[None, None, :]
        back_col = linear_from_srgb(np.array([0.16, 0.06, 0.06], dtype=np.float32))[None, None, :]
        sulcus = np.exp(-((u_c / 0.14) ** 2)) * 0.24 * (1.0 - v * 0.6)
        grain = 0.94 + 0.06 * np.sin(u * 140.0 + np.sin(v * 90.0)) * np.cos(v * 130.0)
        col = tip_col * (1.0 - v[..., None] * 0.85) + back_col * (v[..., None] * 0.85)
        col *= (1.0 - sulcus[..., None]) * grain[..., None]
        return col

    # 3. ORAL CAVITY MUCOSA (warm dark inner-lip border at v=0 fading rapidly to velvety dark maroon-black throat)
    def cavity_fn(u, v):
        rim_col = linear_from_srgb(np.array([0.26, 0.11, 0.10], dtype=np.float32))[None, None, :]
        deep_col = linear_from_srgb(np.array([0.025, 0.010, 0.010], dtype=np.float32))[None, None, :]
        t = smoothstep(0.0, 0.55, v)[..., None]
        return rim_col * (1.0 - t) + deep_col * t

    paint_rect(TEETH_UV, teeth_fn)
    paint_rect(TONGUE_UV, tongue_fn)
    paint_rect(CAVITY_UV, cavity_fn)
    return out


def refine_facial_weights(pos, nrm, uv, jnt, wgt, idx, base_before_oral, minfo):
    """Authors crisp, C1-continuous facial skin weights across all 13 FACIAL_* joints on the head:
      - 3D eyeballs -> 100% FACIAL_L_Eye / FACIAL_R_Eye; eyelid skin has 0.0 eye-sphere weight!
      - STRICT ZERO jaw/lower-lip bleed across the parted lip seam onto the upper lip!
      - Smooth anatomical mandible/jaw, upper/lower lip, bilateral lip-corner (smile/frown),
        eyelid (blink/squint), and brow (raise/furrow) weights.
      - Preserves neck_01/neck_02 body weights smoothly on lower chin/throat!
    """
    jnt = jnt.copy()
    wgt = wgt.copy()
    jpos = minfo['jpos']
    x_mid = minfo['x_mid']
    y_seam = minfo['y_seam']
    hw = minfo['open_half_w']
    z_front = minfo['z_front']
    z_crease = minfo['z_crease']

    head_s = JOINT_INDEX['head']
    jaw_s = JOINT_INDEX['FACIAL_C_Jaw']
    lip_l_s = JOINT_INDEX['FACIAL_C_LipLower']
    lip_u_s = JOINT_INDEX['FACIAL_C_LipUpper']
    cor_l_s = JOINT_INDEX['FACIAL_L_LipCorner']
    cor_r_s = JOINT_INDEX['FACIAL_R_LipCorner']
    eye_l_s = JOINT_INDEX['FACIAL_L_Eye']
    eye_r_s = JOINT_INDEX['FACIAL_R_Eye']
    lidu_l_s = JOINT_INDEX['FACIAL_L_EyelidUpper']
    lidl_l_s = JOINT_INDEX['FACIAL_L_EyelidLower']
    lidu_r_s = JOINT_INDEX['FACIAL_R_EyelidUpper']
    lidl_r_s = JOINT_INDEX['FACIAL_R_EyelidLower']
    brow_l_s = JOINT_INDEX['FACIAL_L_Brow']
    brow_r_s = JOINT_INDEX['FACIAL_R_Brow']

    p_jaw = jpos['FACIAL_C_Jaw']
    p_lu = jpos['FACIAL_C_LipUpper']
    p_ll = jpos['FACIAL_C_LipLower']
    p_cl = jpos['FACIAL_L_LipCorner']
    p_cr = jpos['FACIAL_R_LipCorner']
    p_el = jpos['FACIAL_L_Eye']
    p_er = jpos['FACIAL_R_Eye']
    p_bl = jpos['FACIAL_L_Brow']
    p_br = jpos['FACIAL_R_Brow']

    # Only refine the original + lip-split vertices (0 .. base_before_oral - 1);
    # newly appended oral cavity / teeth / tongue vertices already carry exact 100% surgical weights!
    n_face = base_before_oral
    fp = pos[:n_face]
    fuv = uv[:n_face]

    # 1. Re-skin the 3D eyeball spheres (inEyeUV) to 100% FACIAL_L_Eye / FACIAL_R_Eye!
    is_eye_sphere = (
        (fuv[:, 0] >= 0.130) & (fuv[:, 0] <= 0.370)
        & (fuv[:, 1] >= 0.775) & (fuv[:, 1] <= 1.000)
        & (fp[:, 1] > minfo['y_seam0'] + 0.025)
    )
    eye_idx = np.nonzero(is_eye_sphere)[0]
    for vi in eye_idx:
        jnt[vi] = [eye_l_s if fp[vi, 0] >= x_mid else eye_r_s, 0, 0, 0]
        wgt[vi] = [1.0, 0.0, 0.0, 0.0]

    # 2. Identify head/face skin vertices (exclude eyeball spheres, exclude body below neck)
    face_y_min = float(p_jaw[1] - 0.115)
    face_y_max = float(max(p_bl[1], p_br[1]) + 0.065)
    # Only touch vertices whose existing weights are primarily on head/facial/neck (never hair/shoulders/collar)
    has_head_or_face = np.zeros(n_face, dtype=np.float32)
    for k in range(4):
        jk = jnt[:n_face, k]
        wk = wgt[:n_face, k]
        has_head_or_face += np.where((jk >= head_s) & (jk <= brow_r_s), wk, 0.0)

    cand_mask = (~is_eye_sphere) & (has_head_or_face > 0.20) & (fp[:, 1] > face_y_min) & (fp[:, 1] < face_y_max)
    cand = np.nonzero(cand_mask)[0]

    # Measure exact eye centers from the 3D eyeball sphere vertices themselves!
    el_pts = fp[is_eye_sphere & (fp[:, 0] >= x_mid)]
    er_pts = fp[is_eye_sphere & (fp[:, 0] < x_mid)]
    c_eye_l = el_pts.mean(axis=0) if len(el_pts) > 10 else p_el
    c_eye_r = er_pts.mean(axis=0) if len(er_pts) > 10 else p_er

    # Compute front-of-face weights analytically for every candidate vertex, preserving any non-head (neck) share!
    y_seam_c = y_seam(fp[cand, 0])
    dy_seam = fp[cand, 1] - y_seam_c
    dx_mid = fp[cand, 0] - x_mid
    ax_mid = np.abs(dx_mid)
    front_z = fp[cand, 2] - (p_jaw[2] + 0.012)

    # Lip corner actual coordinates on the detected seam curve
    cl_pos = np.array([x_mid + hw, float(y_seam(x_mid + hw)), minfo['z_corner']], dtype=np.float32)
    cr_pos = np.array([x_mid - hw, float(y_seam(x_mid - hw)), minfo['z_corner']], dtype=np.float32)
    lu_pos = np.array([x_mid, minfo['y_seam0'] + 0.0045, z_front], dtype=np.float32)
    ll_pos = np.array([x_mid, minfo['y_seam0'] - 0.0055, z_front - 0.0015], dtype=np.float32)

    # ---- A. JAW (FACIAL_C_Jaw, slot 10) ----
    # Anatomically, the entire lower mandible & central 65% of the lower lip swing together as a broad
    # natural U-curve (the mandible is a rigid bone — never a V-fold at the center!), while only the
    # outer 35% of the lip tapers smoothly to 0.35 at the two mouth corners so openings are soft ovals!
    u_mouth = np.clip(ax_mid / hw, 0.0, 1.0)
    broad_u = np.maximum(0.0, 1.0 - np.power(u_mouth, 2.6))
    lower_lip_arch = 0.32 + 0.68 * broad_u
    upper_corner_pinch = 0.32 * smoothstep(0.62, 1.00, u_mouth)
    # Near the lip fissure (|dy_seam| < 14 mm inside mouth width), apply exact corner-convergent U-arch;
    # below the lip (chin & mandible), smoothly restore full 1.0 jaw weight across the whole jaw!
    lip_band_y = smoothstep(0.016, 0.002, np.abs(dy_seam))
    lower_jaw_target = lower_lip_arch * lip_band_y + 1.0 * (1.0 - lip_band_y)
    upper_jaw_target = upper_corner_pinch * lip_band_y * smoothstep(0.013, 0.0, dy_seam)
    mouth_jaw_env = np.where(dy_seam <= 0.0, lower_jaw_target, upper_jaw_target)

    # Outside mouth width (cheeks & solid mandible back to ears), transition smoothly along the cheek line!
    cheek_line_y = y_seam_c + smoothstep(hw * 0.90, hw * 2.6, ax_mid) * (p_jaw[1] - minfo['y_seam0'] + 0.012)
    below_cheek_soft = 0.32 * smoothstep(0.026, -0.002, fp[cand, 1] - cheek_line_y) + 0.68 * smoothstep(0.004, -0.024, fp[cand, 1] - cheek_line_y)
    in_mouth_x = smoothstep(hw * 1.25, hw * 0.92, ax_mid)
    jaw_y_env = in_mouth_x * mouth_jaw_env + (1.0 - in_mouth_x) * below_cheek_soft

    # Front-of-jaw Z envelope (solid mandible back toward gonion below ears, fading smoothly before neck nape)
    jaw_z_env = smoothstep(p_jaw[2] - 0.025, p_jaw[2] + 0.022, fp[cand, 2])
    # Lateral width (covers full mandible width cleanly)
    jaw_x_env = smoothstep(0.095, 0.058, ax_mid)
    # Lower neck fadeout (under chin -> throat smoothly gives way to neck)
    jaw_bot_env = smoothstep(minfo['y_seam0'] - 0.092, minfo['y_seam0'] - 0.044, fp[cand, 1])
    w_jaw = np.clip(jaw_y_env * jaw_z_env * jaw_x_env * jaw_bot_env, 0.0, 1.0)
    # Force strict 0.0 jaw weight across central upper lip & philtrum!
    upper_center_lock = (ax_mid < hw * 0.62) & (dy_seam > 0.0)
    w_jaw = np.where(upper_center_lock, 0.0, w_jaw)

    # ---- B. LOWER LIP (FACIAL_C_LipLower, slot 11) ----
    # Strictly on lower lip (dy_seam <= 0), following broad U-profile so lip moves evenly without V-pinch!
    d_ll_y = np.abs(fp[cand, 1] - ll_pos[1]) / 0.0095
    d_ll_z = np.abs(fp[cand, 2] - ll_pos[2]) / 0.024
    w_lip_l = np.where(dy_seam <= 0.0, np.exp(-1.5 * (d_ll_y * d_ll_y + d_ll_z * d_ll_z)) * 0.65 * broad_u, 0.0)
    w_lip_l = np.where(w_lip_l < 0.015, 0.0, w_lip_l)

    # ---- C. UPPER LIP (FACIAL_C_LipUpper, slot 12) ----
    # Strictly on upper lip & philtrum (dy_seam >= 0), following broad Cupid's-bow U-profile!
    d_lu_y = np.abs(fp[cand, 1] - lu_pos[1]) / 0.0105
    d_lu_z = np.abs(fp[cand, 2] - lu_pos[2]) / 0.024
    w_lip_u = np.where(dy_seam >= 0.0, np.exp(-1.45 * (d_lu_y * d_lu_y + d_lu_z * d_lu_z)) * 0.80 * broad_u, 0.0)
    w_lip_u = np.where(w_lip_u < 0.015, 0.0, w_lip_u)

    # ---- D. LIP CORNERS (FACIAL_L/R_LipCorner, slots 13, 14) ----
    # Broad smooth zygomaticus/risorius pull extending smoothly into outer lips & nasolabial cheek pads
    # so smiling curves BOTH lips warmly upward into a genuine smile and frowning curves them smoothly down!
    d_cl = np.sqrt(((fp[cand, 0] - (cl_pos[0] + 0.002)) / 0.0235) ** 2 + ((fp[cand, 1] - (cl_pos[1] + 0.002)) / 0.0165) ** 2 + ((fp[cand, 2] - cl_pos[2]) / 0.028) ** 2)
    d_cr = np.sqrt(((fp[cand, 0] - (cr_pos[0] - 0.002)) / 0.0235) ** 2 + ((fp[cand, 1] - (cr_pos[1] + 0.002)) / 0.0165) ** 2 + ((fp[cand, 2] - cr_pos[2]) / 0.028) ** 2)
    w_cor_l = np.exp(-1.35 * d_cl * d_cl) * 0.86 * smoothstep(x_mid - 0.002, x_mid + hw * 0.45, fp[cand, 0])
    w_cor_r = np.exp(-1.35 * d_cr * d_cr) * 0.86 * smoothstep(x_mid + 0.002, x_mid - hw * 0.45, fp[cand, 0])
    w_cor_l = np.where(w_cor_l < 0.015, 0.0, w_cor_l)
    w_cor_r = np.where(w_cor_r < 0.015, 0.0, w_cor_r)

    # ---- E. EYELIDS (FACIAL_L/R_EyelidUpper/Lower, slots 17..20) ----
    # Tight smooth weight on fleshy orbital lids (zero on eyeball spheres, smooth falloff to brow/cheek!)
    def lid_weights(c_eye, sgn_side):
        dx = (fp[cand, 0] - c_eye[0]) / 0.0185
        dy = fp[cand, 1] - c_eye[1]
        dz_ok = smoothstep(c_eye[2] - 0.002, c_eye[2] + 0.007, fp[cand, 2])
        # Upper lid: y in [c_eye.y + 0.001, c_eye.y + 0.014]
        du_y = (dy - 0.0068) / 0.0062
        wu = np.exp(-1.5 * (dx * dx + du_y * du_y)) * dz_ok * smoothstep(0.000, 0.0035, dy) * 0.80
        # Lower lid: y in [c_eye.y - 0.013, c_eye.y - 0.001]
        dl_y = (dy + 0.0062) / 0.0058
        wl = np.exp(-1.5 * (dx * dx + dl_y * dl_y)) * dz_ok * smoothstep(0.000, -0.0035, dy) * 0.72
        side_ok = smoothstep(x_mid - 0.003 * sgn_side, x_mid + 0.006 * sgn_side, fp[cand, 0]) if sgn_side > 0 else smoothstep(x_mid + 0.003, x_mid - 0.006, fp[cand, 0])
        wu = np.where(wu * side_ok < 0.015, 0.0, wu * side_ok)
        wl = np.where(wl * side_ok < 0.015, 0.0, wl * side_ok)
        return wu, wl

    w_lidu_l, w_lidl_l = lid_weights(c_eye_l, +1.0)
    w_lidu_r, w_lidl_r = lid_weights(c_eye_r, -1.0)

    # ---- F. BROWS (FACIAL_L/R_Brow, slots 21, 22) ----
    # Smooth expressive supraorbital ridge envelope centered above each eye
    def brow_weight(c_eye, p_brow, sgn_side):
        by = max(float(p_brow[1]), float(c_eye[1]) + 0.0165)
        bx = float(c_eye[0])
        dx = (fp[cand, 0] - bx) / 0.025
        dy = (fp[cand, 1] - by) / 0.0105
        dz_ok = smoothstep(c_eye[2] - 0.004, c_eye[2] + 0.008, fp[cand, 2])
        wb = np.exp(-1.4 * (dx * dx + dy * dy)) * dz_ok * smoothstep(c_eye[1] + 0.008, c_eye[1] + 0.014, fp[cand, 1]) * 0.88
        side_ok = smoothstep(x_mid - 0.006, x_mid + 0.006, fp[cand, 0]) if sgn_side > 0 else smoothstep(x_mid + 0.006, x_mid - 0.006, fp[cand, 0])
        wb = wb * side_ok
        return np.where(wb < 0.015, 0.0, wb)

    w_brow_l = brow_weight(c_eye_l, p_bl, +1.0)
    w_brow_r = brow_weight(c_eye_r, p_br, -1.0)

    # Combine cleanly into top-4 joints per candidate vertex while preserving exact non-head (neck/spine) share!
    all_facial = [
        (jaw_s, w_jaw),
        (lip_l_s, w_lip_l),
        (lip_u_s, w_lip_u),
        (cor_l_s, w_cor_l),
        (cor_r_s, w_cor_r),
        (lidu_l_s, w_lidu_l),
        (lidl_l_s, w_lidl_l),
        (lidu_r_s, w_lidu_r),
        (lidl_r_s, w_lidl_r),
        (brow_l_s, w_brow_l),
        (brow_r_s, w_brow_r),
    ]

    for ci, vi in enumerate(cand):
        # Preserve any non-head body weights (neck_01, neck_02, clavicle, etc.) verbatim!
        non_head = []
        non_head_sum = 0.0
        for k in range(4):
            jk = int(jnt[vi, k])
            wk = float(wgt[vi, k])
            if wk > 1e-5 and (jk < head_s or jk > brow_r_s):
                non_head.append((jk, wk))
                non_head_sum += wk
        head_budget = max(0.0, 1.0 - non_head_sum)
        if head_budget <= 1e-5:
            continue

        # Gather active facial weights for this vertex
        f_list = []
        # Jaw vs LipLower: on lower lip, FACIAL_C_LipLower is a CHILD of FACIAL_C_Jaw in the skeleton,
        # so LipLower carries jaw motion + its own offset! Therefore jaw_rem = max(0, w_jaw - w_lip_l - 0.5*w_cor).
        wl = float(w_lip_l[ci])
        wu = float(w_lip_u[ci])
        wcl = float(w_cor_l[ci])
        wcr = float(w_cor_r[ci])
        wj_raw = float(w_jaw[ci])
        # Avoid double-counting lip_l inside jaw, and allow corners to share smoothly with jaw on lower lip
        wj = max(0.0, wj_raw - wl - 0.45 * (wcl + wcr))
        # On lower lip, lip_l is child of jaw so total jaw-driven share is wj + wl; keep sum <= 1.0
        if wj > 0.01:
            f_list.append((jaw_s, wj))
        if wl > 0.01:
            f_list.append((lip_l_s, wl))
        if wu > 0.01:
            f_list.append((lip_u_s, wu))
        if wcl > 0.01:
            f_list.append((cor_l_s, wcl))
        if wcr > 0.01:
            f_list.append((cor_r_s, wcr))
        for js, arr in all_facial[5:]:
            wv = float(arr[ci])
            if wv > 0.01:
                f_list.append((js, wv))

        f_sum = sum(w for _, w in f_list)
        if f_sum > 1.0:
            f_list = [(j, w / f_sum) for j, w in f_list]
            w_head = 0.0
        else:
            w_head = 1.0 - f_sum

        combined = list(non_head)
        if w_head > 1e-5:
            combined.append((head_s, w_head * head_budget))
        for j, w in f_list:
            combined.append((j, w * head_budget))

        # Keep top 4 and renormalize to 1.0
        combined.sort(key=lambda kv: -kv[1])
        combined = combined[:4]
        tot = sum(w for _, w in combined) or 1.0
        for k in range(4):
            if k < len(combined):
                jnt[vi, k] = combined[k][0]
                wgt[vi, k] = combined[k][1] / tot
            else:
                jnt[vi, k] = combined[0][0]
                wgt[vi, k] = 0.0

    # Verify zero bridging triangles across upper-lip vs lower-lip dominant jaw weights!
    tris = idx.reshape(-1, 3)
    jaw_share = np.zeros(len(pos), dtype=np.float32)
    for k in range(4):
        jaw_share += np.where((jnt[:, k] == jaw_s) | (jnt[:, k] == lip_l_s), wgt[:, k], 0.0)
    lip_zone = (
        (np.abs(pos[:, 0] - x_mid) < hw * 0.75)
        & (np.abs(pos[:, 1] - minfo['y_seam0']) < 0.008)
        & (pos[:, 2] > z_crease - 0.004)
    )
    lt = tris[lip_zone[tris].all(axis=1)]
    js_t = jaw_share[lt]
    bridged = int(((js_t.min(axis=1) < 0.05) & (js_t.max(axis=1) > 0.55)).sum())
    print(
        f"  [weights] skinned {len(eye_idx)} eyeball verts to FACIAL_L/R_Eye, refined {len(cand)} face verts, "
        f"lip-zone jaw-bridging tris={bridged}"
    )
    return jnt, wgt


def pose_face_preview(pos, nrm, jnt, wgt, jpos, expr):
    """Applies exact CPU replica of our GPU facial joint transforms for offline 4-pose visual QC."""
    # Build local delta 4x4 matrices for slots 10..22 around their exact rest pivots
    mats = {j: np.eye(4, dtype=np.float32) for j in range(len(JOINTS))}

    def rot_x_at(pivot, rad):
        c, s = math.cos(rad), math.sin(rad)
        R = np.array([[1, 0, 0], [0, c, -s], [0, s, c]], dtype=np.float32)
        M = np.eye(4, dtype=np.float32)
        M[:3, :3] = R
        M[:3, 3] = pivot - R @ pivot
        return M

    def trans(dx, dy, dz):
        M = np.eye(4, dtype=np.float32)
        M[:3, 3] = [dx, dy, dz]
        return M

    jaw_open = expr.get('jaw', 0.0)
    smile = expr.get('smile', 0.0)
    frown = expr.get('frown', 0.0)
    brow_raise = expr.get('brow_raise', 0.0)
    brow_furrow = expr.get('brow_furrow', 0.0)
    lip_round = expr.get('lip_round', 0.0)

    # Jaw rotates naturally (+X pitch in glTF +Y up / +Z forward: ~12.5 deg max for natural speech!)
    M_jaw = rot_x_at(jpos['FACIAL_C_Jaw'], jaw_open * 0.22)
    mats[JOINT_INDEX['FACIAL_C_Jaw']] = M_jaw
    # Lower lip inherits jaw + subtle relaxation & gentle forward rounding on O/U vowels (never extreme pinch!)
    mats[JOINT_INDEX['FACIAL_C_LipLower']] = M_jaw @ trans(0.0, -jaw_open * 0.0008 - smile * 0.0010 + frown * 0.0010, lip_round * 0.0028)
    # Upper lip lifts in a natural Cupid's-bow arch on smile/open speech (revealing curved upper front teeth!)
    mats[JOINT_INDEX['FACIAL_C_LipUpper']] = trans(0.0, smile * 0.0036 + jaw_open * 0.0022 - frown * 0.0008, lip_round * 0.0030 + smile * 0.0006)
    # Lip corners: warm smile sweeps corners UP, OUT & BACK; frown pulls DOWN; gentle natural rounding on O/U
    dx_c = smile * 0.0056 - frown * 0.0018 - lip_round * 0.0028
    dy_c = smile * 0.0080 - frown * 0.0060 - jaw_open * 0.0012
    dz_c = -smile * 0.0050 + lip_round * 0.0032
    mats[JOINT_INDEX['FACIAL_L_LipCorner']] = trans(+dx_c, dy_c, dz_c)
    mats[JOINT_INDEX['FACIAL_R_LipCorner']] = trans(-dx_c, dy_c, dz_c)
    # Brows: raise lifts UP; furrow drops DOWN & pulls INWARD
    dx_b = -brow_furrow * 0.0034
    dy_b = brow_raise * 0.0054 - brow_furrow * 0.0046
    mats[JOINT_INDEX['FACIAL_L_Brow']] = trans(+dx_b, dy_b, brow_furrow * 0.0015)
    mats[JOINT_INDEX['FACIAL_R_Brow']] = trans(-dx_b, dy_b, brow_furrow * 0.0015)
    # Lower eyelids lift subtly & glide slightly forward (never clipping sclera!) during Duchenne smile
    mats[JOINT_INDEX['FACIAL_L_EyelidLower']] = trans(0.0, smile * 0.0012, smile * 0.0006)
    mats[JOINT_INDEX['FACIAL_R_EyelidLower']] = trans(0.0, smile * 0.0012, smile * 0.0006)
    # Upper eyelids lower slightly on furrow/squint
    mats[JOINT_INDEX['FACIAL_L_EyelidUpper']] = trans(0.0, -brow_furrow * 0.0016 + brow_raise * 0.0015, 0.0)
    mats[JOINT_INDEX['FACIAL_R_EyelidUpper']] = trans(0.0, -brow_furrow * 0.0016 + brow_raise * 0.0015, 0.0)

    out_p = np.zeros_like(pos)
    out_n = np.zeros_like(nrm)
    for k in range(4):
        jk = jnt[:, k]
        wk = wgt[:, k:k + 1]
        for j_id in np.unique(jk):
            m = (jk == j_id) & (wk[:, 0] > 1e-5)
            if not m.any():
                continue
            M = mats[int(j_id)]
            out_p[m] += wk[m] * (pos[m] @ M[:3, :3].T + M[:3, 3])
            out_n[m] += wk[m] * (nrm[m] @ M[:3, :3].T)
    nl = np.linalg.norm(out_n, axis=1, keepdims=True)
    out_n /= np.maximum(nl, 1e-6)
    return out_p, out_n


def render_mouth_preview(pos, nrm, uv, jnt, wgt, idx, img_rgb_u8, minfo, out_path: Path):
    """Renders a 4-panel orthographic close-up face QC sheet:
    [1] Neutral Closed  [2] Open Speech ('Ah')  [3] Warm Smile  [4] Worried Frown."""
    H, W = img_rgb_u8.shape[:2]
    lin = linear_from_srgb(img_rgb_u8.astype(np.float32) / 255.0)
    jpos = minfo['jpos']
    cx = minfo['x_mid']
    cy = 0.5 * (minfo['y_seam0'] + float(jpos['FACIAL_L_Eye'][1])) - 0.006
    cz = minfo['z_front']
    center = np.array([cx, cy, cz], dtype=np.float32)

    fm = (np.abs(pos[:, 0] - cx) < 0.095) & (np.abs(pos[:, 1] - cy) < 0.115) & (pos[:, 2] > cz - 0.085)
    tris = idx.reshape(-1, 3)
    fidx = tris[fm[tris].all(axis=1)]
    # Compact local subset so posing + rasterization runs in ~1 second!
    used_v, inv = np.unique(fidx, return_inverse=True)
    l_pos = pos[used_v]
    l_nrm = nrm[used_v]
    l_uv = uv[used_v]
    l_jnt = jnt[used_v]
    l_wgt = wgt[used_v]
    l_tris = inv.reshape(-1, 3)

    sun = np.array([0.36, 0.42, 0.83], dtype=np.float32)
    sun /= np.linalg.norm(sun)
    S = 320
    poses = [
        ('neutral', {}),
        ('speech_ah', {'jaw': 0.72, 'lip_round': 0.12, 'brow_raise': 0.22}),
        ('smile', {'smile': 0.95, 'jaw': 0.14, 'brow_raise': 0.22}),
        ('frown', {'frown': 0.95, 'brow_furrow': 0.95, 'jaw': 0.04}),
    ]
    strips = []
    for _, expr in poses:
        pp, nn = pose_face_preview(l_pos, l_nrm, l_jnt, l_wgt, jpos, expr)
        pr = pp - center
        p2x = (pr[:, 0] + 0.088) / 0.176 * S
        p2y = (0.098 - pr[:, 1]) / 0.196 * S
        zbuf = np.full((S, S), -1e9, dtype=np.float32)
        img = np.full((S, S, 3), 0.08, dtype=np.float32)
        for a, b, c in l_tris:
            xs = (p2x[a], p2x[b], p2x[c])
            ys = (p2y[a], p2y[b], p2y[c])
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
                        z = w0 * pr[a, 2] + w1 * pr[b, 2] + w2 * pr[c, 2]
                        if z > zbuf[py_i, px_i]:
                            zbuf[py_i, px_i] = z
                            uu = w0 * l_uv[a, 0] + w1 * l_uv[b, 0] + w2 * l_uv[c, 0]
                            vv = w0 * l_uv[a, 1] + w1 * l_uv[b, 1] + w2 * l_uv[c, 1]
                            vn = w0 * nn[a] + w1 * nn[b] + w2 * nn[c]
                            vn /= max(float(np.linalg.norm(vn)), 1e-6)
                            col = lin[int(np.clip(vv * H, 0, H - 1)), int(np.clip(uu * W, 0, W - 1))]
                            ndl = max(0.0, float(np.dot(vn, sun)))
                            # Recessed oral cavity AO inside teeth/tongue/cavity patch
                            ao = 0.72 if (MOUTH_U_MIN <= uu <= MOUTH_U_MAX and MOUTH_V_MIN <= vv <= MOUTH_V_MAX) else 1.0
                            img[py_i, px_i] = col * (0.28 + 1.12 * ndl) * ao
        strips.append(np.round(np.clip(srgb_from_linear(img), 0.0, 1.0) * 255.0).astype(np.uint8))

    out_path.parent.mkdir(parents=True, exist_ok=True)
    Image.fromarray(np.concatenate(strips, axis=1)).save(out_path)
    print(f"  [preview] saved {out_path} (neutral | speech_ah | smile | frown)")


def write_glb_with_mouth(src_g, src_bin, out_path: Path, attrs, indices, img_rgb_u8):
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
        'extras': {**src_g.get('extras', {}), 'has3DMouth': True},
    }

    jbytes = json.dumps(out_json, separators=(',', ':')).encode('utf-8')
    jpad = (4 - (len(jbytes) % 4)) % 4
    jbytes += b' ' * jpad
    bin_bytes = b''.join(chunks)
    total = 12 + 8 + len(jbytes) + 8 + len(bin_bytes)
    header = struct.pack('<III', 0x46546C67, 2, total)
    jchunk = struct.pack('<II', len(jbytes), 0x4E4F534A) + jbytes
    bchunk = struct.pack('<II', len(bin_bytes), 0x004E4942) + bin_bytes
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_bytes(header + jchunk + bchunk)
    print(f"  [write] {out_path} ({total / 1048576:.2f} MiB, verts={len(attrs['POSITION'])}, tris={len(indices)//3}, has3DMouth=True)")


def process_glb(in_path: Path, out_path: Path, preview_path: Path = None, preview_only=False):
    print(f"Adding physical 3D openable mouth, teeth, tongue & facial rig weights to {in_path.name}...")
    g, bin_data = read_glb(in_path)
    if not g.get('extras', {}).get('has3DEyeballs'):
        raise SystemExit(f"{in_path} must be processed by scripts/add-crew-eyeballs.py first (reserves bottom UV strip).")
    if g.get('extras', {}).get('has3DMouth'):
        raise SystemExit(f"{in_path} already has has3DMouth=True; pass the pre-mouth eyeball GLB.")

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

    jpos = joint_rest_positions(g, bin_data)
    minfo = measure_mouth(pos, nrm, uv, img_u8, jpos)

    # 1. Exact topological lip fissure split
    s_pos, s_nrm, s_uv, s_jnt, s_wgt, s_reg, s_col0, s_idx, u_edges, l_edges = split_lip_seam(
        pos, nrm, uv, jnt, wgt, reg, col0, idx, minfo
    )
    base_before_oral = len(s_pos)

    # 2. Build watertight dark oral cavity, upper & lower dental arches, and physical 3D tongue
    m_pos, m_nrm, m_uv, m_jnt, m_wgt, m_reg, m_idx = build_oral_cavity_teeth_tongue(
        s_pos, s_nrm, s_uv, u_edges, l_edges, minfo
    )

    all_pos = np.concatenate([s_pos, m_pos], axis=0)
    all_nrm = np.concatenate([s_nrm, m_nrm], axis=0)
    all_uv = np.concatenate([s_uv, m_uv], axis=0)
    all_jnt = np.concatenate([s_jnt, m_jnt], axis=0)
    all_wgt = np.concatenate([s_wgt, m_wgt], axis=0)
    all_reg = np.concatenate([s_reg, m_reg], axis=0)
    all_idx = np.concatenate([s_idx, m_idx], axis=0)

    # 3. Refine facial joint weights (strictly 0 jaw bleed on upper lip, 3D eyeballs -> FACIAL_L/R_Eye)
    all_jnt, all_wgt = refine_facial_weights(all_pos, all_nrm, all_uv, all_jnt, all_wgt, all_idx, base_before_oral, minfo)

    # 4. Paint crisp teeth/gums, tongue & oral cavity into unused bottom-right reserved UV strip
    img_u8 = paint_mouth_texture_patch(img_u8)

    attrs = {
        'POSITION': all_pos, 'NORMAL': all_nrm, 'TEXCOORD_0': all_uv,
        'JOINTS_0': all_jnt, 'WEIGHTS_0': all_wgt, '_REGION': all_reg,
    }
    if s_col0 is not None:
        m_col0 = np.column_stack([m_uv[:, 0], m_uv[:, 1], np.full(len(m_pos), -10.0, dtype=np.float32)])
        attrs['COLOR_0'] = np.concatenate([s_col0, m_col0], axis=0)

    if preview_path is not None:
        render_mouth_preview(all_pos, all_nrm, all_uv, all_jnt, all_wgt, all_idx, img_u8, minfo, preview_path)

    if preview_only:
        return
    write_glb_with_mouth(g, bin_data, out_path, attrs, all_idx, img_u8)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('in_glb', type=Path)
    ap.add_argument('out_glb', type=Path, nargs='?', default=None)
    ap.add_argument('--preview', type=Path, default=None)
    ap.add_argument('--preview-only', action='store_true')
    args = ap.parse_args()
    out = args.out_glb or args.in_glb
    process_glb(args.in_glb, out, preview_path=args.preview, preview_only=args.preview_only)


if __name__ == '__main__':
    main()
