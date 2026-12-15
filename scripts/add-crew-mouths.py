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

TEETH_UV = (0.465, 0.633, 0.812, 0.984)   # u0, u1, v0, v1 (14 exact slots x 0.012 wide; lower v=[.814,.892], upper v=[.904,.982])
GUM_UV = (0.638, 0.652, 0.795, 0.985)     # u0, u1, v0, v1 (intact gingival gum ridge behind individual teeth)
TONGUE_UV = (0.658, 0.805, 0.795, 0.985)  # u0, u1, v0, v1
CAVITY_UV = (0.820, 0.955, 0.795, 0.985)  # u0, u1, v0, v1

LIVING_TEETH_TEMPLATE = ROOT / '.tripo' / 'skeleton-206' / 'teeth-living-28.json'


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

    # Quantized 3D position key (0.01 mm grid) so coincident midline UV-seam vertices ALWAYS compute
    # bit-identical s_safe, crossing parameter t, and split position (eliminates midline lower-lip notch!).
    pos_q = np.round(pos * 1e5).astype(np.int64)
    in_slit_zone = (
        not_eye
        & (np.abs(pos[:, 0] - x_mid) < hw)
        & (np.abs(s_val) < 0.011)
        & (pos[:, 2] > z_curve - 0.016)
        & (nrm[:, 2] > -0.75)
    )

    # Slight nudge for any vertex landing almost exactly on s == 0, keyed by quantized 3D position;
    # nudge BOTH s_safe AND pos[:, 1] by +/-0.02 mm so refine_facial_weights ALWAYS agrees with split_lip_seam's sign!
    pos = pos.copy()
    s_safe = s_val.copy()
    near_zero_idx = np.nonzero(in_slit_zone & (np.abs(s_safe) < 2e-5))[0]
    if len(near_zero_idx):
        q_s = {}
        for vi in near_zero_idx:
            pk = (int(pos_q[vi, 0]), int(pos_q[vi, 1]), int(pos_q[vi, 2]))
            if pk not in q_s:
                q_s[pk] = 2e-5 if s_safe[vi] >= 0.0 else -2e-5
            s_safe[vi] = q_s[pk]
            pos[vi, 1] = float(y_curve[vi]) + q_s[pk]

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
    pos_edge_geom = {}  # canonicalized (pos_q[a], pos_q[b]) -> (p, n, gap) so UV-seam coincident edges match bit-for-bit!

    # Track directed boundary edges along upper rim and lower rim
    upper_edges = []
    lower_edges = []

    def get_cut_verts(va, vb):
        key = (va, vb) if va < vb else (vb, va)
        if key in edge_cache:
            return edge_cache[key]
        pka = (int(pos_q[va, 0]), int(pos_q[va, 1]), int(pos_q[va, 2]))
        pkb = (int(pos_q[vb, 0]), int(pos_q[vb, 1]), int(pos_q[vb, 2]))
        if pka <= pkb:
            p_key = (pka, pkb)
            v_lo, v_hi = va, vb
        else:
            p_key = (pkb, pka)
            v_lo, v_hi = vb, va

        if p_key in pos_edge_geom:
            p_base, n_base, t_lo, gap = pos_edge_geom[p_key]
            t_cur = t_lo if v_lo == va else (1.0 - t_lo)
        else:
            s_lo = float(s_safe[v_lo])
            s_hi = float(s_safe[v_hi])
            t_lo = float(np.clip(-s_lo / (s_hi - s_lo), 0.04, 0.96))
            p_base = (1.0 - t_lo) * pos[v_lo] + t_lo * pos[v_hi]
            # Snap Y right onto exact smooth y_seam(x) and tuck fissure very subtly inward (-0.25mm)
            # so upper & lower rounded vermilion lip cushions kiss naturally shut at rest!
            p_base[1] = float(y_seam_fn(p_base[0]))
            u_frac = abs(float(p_base[0]) - x_mid) / hw
            c_fade = float(max(0.0, 1.0 - u_frac * u_frac))
            p_base[2] -= 0.00025 * c_fade
            n_base = (1.0 - t_lo) * nrm[v_lo] + t_lo * nrm[v_hi]
            nl = float(np.linalg.norm(n_base))
            n_base = n_base / max(nl, 1e-6)
            # Sub-pixel micro-separation (0.055 mm each side = 0.11 mm total: invisible closed kiss at rest,
            # yet >3.8x above 16-bit continuum quantization LSB so Meshopt never re-welds upper & lower lips!)
            gap = 0.000055 * c_fade
            pos_edge_geom[p_key] = (p_base, n_base, t_lo, gap)
            t_cur = t_lo if v_lo == va else (1.0 - t_lo)

        sa = float(s_safe[va])
        u_tex = (1.0 - t_cur) * uv[va] + t_cur * uv[vb]

        # Copy 1: upper lip rim vertex (smoothly tilted downward normal into the labial fissure!)
        u_idx = base_n + len(new_pos)
        pu = p_base.copy()
        pu[1] += gap
        nu = np.array([n_base[0] * 0.75, -0.32, max(0.55, float(n_base[2]))], dtype=np.float32)
        nu /= max(float(np.linalg.norm(nu)), 1e-6)
        new_pos.append(pu)
        new_nrm.append(nu)
        new_uv.append(u_tex.copy())
        new_jnt.append(jnt[va].copy() if sa > 0 else jnt[vb].copy())
        new_wgt.append(wgt[va].copy() if sa > 0 else wgt[vb].copy())
        new_reg.append(reg[va].copy() if sa > 0 else reg[vb].copy())
        if new_col0 is not None:
            new_col0.append((1.0 - t_cur) * col0[va] + t_cur * col0[vb])

        # Copy 2: lower lip rim vertex (smoothly tilted upward normal into the labial fissure!)
        l_idx = base_n + len(new_pos)
        pl = p_base.copy()
        pl[1] -= gap
        nl_v = np.array([n_base[0] * 0.75, +0.32, max(0.55, float(n_base[2]))], dtype=np.float32)
        nl_v /= max(float(np.linalg.norm(nl_v)), 1e-6)
        new_pos.append(pl)
        new_nrm.append(nl_v)
        new_uv.append(u_tex.copy())
        new_jnt.append(jnt[va].copy() if sa < 0 else jnt[vb].copy())
        new_wgt.append(wgt[va].copy() if sa < 0 else wgt[vb].copy())
        new_reg.append(reg[va].copy() if sa < 0 else reg[vb].copy())
        if new_col0 is not None:
            new_col0.append((1.0 - t_cur) * col0[va] + t_cur * col0[vb])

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


def build_oral_cavity_teeth_tongue(pos, nrm, uv, jnt, wgt, reg, upper_edges, lower_edges, minfo):
    """Builds:
      1. True 3D rounded vermilion lip roll (Ring 0 -> Ring 1 -> Ring 2A, keeping EXACT Face Lip UV,
         EXACT SKIN _REGION, and EXACT outer rim skinning weights — ZERO UV jumps, ZERO fangs!).
      2. Clean duplicated UV-seam at the tucked-back inner wet-line (Ring 2B, hidden 2.4 mm inside
         behind the rounded vermilion cushion, carrying CAVITY_UV + _REGION=0 + identical weights)
         extruding into a watertight dark oral cavity + lateral cheek walls.
      3. Outward-CCW-verified physical 3D upper & lower dental arches (sculpted teeth + gums).
      4. Outward-CCW-verified physical 3D tongue resting inside the lower dental arch.
    """
    head_slot = JOINT_INDEX['head']
    jaw_slot = JOINT_INDEX['FACIAL_C_Jaw']

    x_mid = minfo['x_mid']
    y0 = minfo['y_seam0']
    hw = minfo['open_half_w']
    z_front = minfo['z_front']
    z_crease = minfo['z_crease']

    add_pos, add_nrm, add_uv, add_jnt, add_wgt, add_reg, add_idx = [], [], [], [], [], [], []
    base_n = len(pos)

    def push_v(p, n, u_t, j0, w0, j1=head_slot, w1=0.0, reg_val=(0, 0, 0, 0)):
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
        add_reg.append(reg_val)
        return vi

    def push_v_skin(p, n, u_t, j_vec, w_vec, reg_vec):
        vi = base_n + len(add_pos)
        add_pos.append(p)
        nl = math.sqrt(n[0] * n[0] + n[1] * n[1] + n[2] * n[2])
        add_nrm.append((n[0] / max(nl, 1e-6), n[1] / max(nl, 1e-6), n[2] / max(nl, 1e-6)))
        add_uv.append(u_t)
        add_jnt.append((int(j_vec[0]), int(j_vec[1]), int(j_vec[2]), int(j_vec[3])))
        add_wgt.append((float(w_vec[0]), float(w_vec[1]), float(w_vec[2]), float(w_vec[3])))
        add_reg.append((int(reg_vec[0]), int(reg_vec[1]), int(reg_vec[2]), int(reg_vec[3])))
        return vi

    def blend_skin_toward(j_vec, w_vec, target_j, alpha):
        """Smoothly blends a vertex's 4-joint skin toward target_j by alpha in [0, 1] without dropping continuity."""
        acc = {}
        for k in range(4):
            wk = float(w_vec[k]) * (1.0 - alpha)
            if wk > 1e-5:
                jk = int(j_vec[k])
                acc[jk] = acc.get(jk, 0.0) + wk
        if alpha > 1e-5:
            acc[target_j] = acc.get(target_j, 0.0) + alpha
        items = sorted(acc.items(), key=lambda kv: -kv[1])[:4]
        tot = sum(w for _, w in items) or 1.0
        jo = [items[k][0] if k < len(items) else items[0][0] for k in range(4)]
        wo = [items[k][1] / tot if k < len(items) else 0.0 for k in range(4)]
        return jo, wo

    def get_p_n(vi):
        if vi < base_n:
            return pos[vi], nrm[vi]
        li = vi - base_n
        return add_pos[li], add_nrm[li]

    flipped_tris = [0]

    def push_tri_oriented(i0, i1, i2, hint_n=None):
        """Appends triangle (i0, i1, i2) guaranteeing CCW winding facing its air-side normal (never inside-out!)."""
        p0, n0 = get_p_n(i0)
        p1, n1 = get_p_n(i1)
        p2, n2 = get_p_n(i2)
        e1x, e1y, e1z = float(p1[0] - p0[0]), float(p1[1] - p0[1]), float(p1[2] - p0[2])
        e2x, e2y, e2z = float(p2[0] - p0[0]), float(p2[1] - p0[1]), float(p2[2] - p0[2])
        fx = e1y * e2z - e1z * e2y
        fy = e1z * e2x - e1x * e2z
        fz = e1x * e2y - e1y * e2x
        if hint_n is not None:
            hx, hy, hz = hint_n
        else:
            hx = float(n0[0] + n1[0] + n2[0])
            hy = float(n0[1] + n1[1] + n2[1])
            hz = float(n0[2] + n1[2] + n2[2])
        if fx * hx + fy * hy + fz * hz < 0.0:
            add_idx.extend([i0, i2, i1])
            flipped_tris[0] += 1
        else:
            add_idx.extend([i0, i1, i2])

    cav_u0, cav_u1, cav_v0, cav_v1 = CAVITY_UV
    z_back = z_crease - 0.044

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
        """Builds a 2-ring Face-UV vermilion lip roll (Ring 0 -> Ring 1 -> Ring 2A, reg=SKIN)
        followed by a clean duplicated UV-seam at Ring 2B (CAVITY_UV, reg=0) -> Ring 3 -> Ring 4 -> Ring 5 -> Throat!
        ZERO triangles ever bridge Face UV to CAVITY_UV or SKIN reg=3 to ORAL reg=0!"""
        rim_map = {}
        sgn = +1.0 if is_upper else -1.0
        deep_j = head_slot if is_upper else jaw_slot

        def get_chains(vi):
            if vi in rim_map:
                return rim_map[vi]
            p0 = pos[vi]
            x, y, z = float(p0[0]), float(p0[1]), float(p0[2])
            u_norm = float(np.clip((x - x_mid) / hw, -1.0, 1.0))
            c_fade = max(0.0, 1.0 - u_norm * u_norm)
            face_uv = (float(uv[vi, 0]), float(uv[vi, 1]))
            face_reg = reg[vi]
            rj, rw = jnt[vi], wgt[vi]
            nx_in = -(x - x_mid) * 5.0

            # --- Part A: Rounded 3D vermilion lip roll (EXACT Face Lip UV, EXACT SKIN reg, EXACT outer rim weights!) ---
            p_r1 = (x, y + sgn * 0.00038 * c_fade, z - 0.00095)
            n_r1 = (nx_in * 0.25, -sgn * 0.72, 0.69)
            v_r1 = push_v_skin(p_r1, n_r1, face_uv, rj, rw, face_reg)

            p_r2 = (x, y + sgn * 0.00145 * (0.16 + 0.84 * c_fade), z - 0.00235)
            n_r2 = (nx_in * 0.30, -sgn * 0.92, 0.38)
            v_r2_face = push_v_skin(p_r2, n_r2, face_uv, rj, rw, face_reg)

            # --- Part B: Clean duplicated UV-seam at tucked inner wet-line (EXACT same 3D pos, normal & weights!) ---
            ru = cav_u0 + (0.5 + 0.42 * u_norm) * (cav_u1 - cav_u0)
            v_r2_cav = push_v_skin(p_r2, n_r2, (ru, cav_v0 + 0.05 * (cav_v1 - cav_v0)), rj, rw, (0, 0, 0, 0))

            cav_specs = [
                (x, y + sgn * 0.0052 * (0.20 + 0.80 * c_fade), z - 0.0068,
                 (nx_in * 0.45, -sgn * 0.92, 0.35), cav_v0 + 0.28 * (cav_v1 - cav_v0), 0.35),
                (x_mid + (x - x_mid) * 1.10, y + sgn * 0.0150 * (0.22 + 0.78 * c_fade), z - 0.019,
                 (nx_in * 1.40, -sgn * 0.94, 0.25), cav_v0 + 0.62 * (cav_v1 - cav_v0), 0.75),
                (x_mid + (x - x_mid) * 0.82, y + sgn * 0.0142 * (0.30 + 0.70 * c_fade), z_back + 0.004,
                 (nx_in * 1.80, -sgn * 0.50, 0.85), cav_v0 + 0.92 * (cav_v1 - cav_v0), 0.92 if is_upper else 0.72),
            ]
            cav_chain = [v_r2_cav]
            for rx, ry, rz, rn, rv, alpha in cav_specs:
                bj, bw = blend_skin_toward(rj, rw, deep_j, alpha)
                cav_chain.append(push_v_skin((rx, ry, rz), rn, (ru, rv), bj, bw, (0, 0, 0, 0)))

            res = ([vi, v_r1, v_r2_face], cav_chain)
            rim_map[vi] = res
            return res

        for a, b in edges:
            fa, ca = get_chains(a)
            fb, cb = get_chains(b)
            # 1. Face-UV vermilion lip roll (Ring 0 -> Ring 1 -> Ring 2A: pure Face UV & SKIN reg!)
            for k in range(len(fa) - 1):
                push_tri_oriented(fa[k], fb[k], fb[k + 1])
                push_tri_oriented(fa[k], fb[k + 1], fa[k + 1])
            # 2. Pure CAVITY_UV oral cavity sleeve (Ring 2B -> Ring 3 -> Ring 4 -> Ring 5: pure ORAL reg=0!)
            for k in range(len(ca) - 1):
                push_tri_oriented(ca[k], cb[k], cb[k + 1])
                push_tri_oriented(ca[k], cb[k + 1], ca[k + 1])
            # 3. Seal rear cavity ring to throat center cap
            t_cap = throat_upper if is_upper else throat_lower
            push_tri_oriented(ca[-1], cb[-1], t_cap, hint_n=(0.0, 0.0, 1.0))

        return rim_map

    u_chains = build_rim_skirt(upper_edges, True)
    l_chains = build_rim_skirt(lower_edges, False)

    # Lateral inner cheek walls strictly connecting CAVITY_UV chains (Ring 2B..5) at left & right extremes
    # (never touches Face-UV Ring 0/1/2A so zero UV jumps at corners!).
    if u_chains and l_chains:
        u_sorted = sorted(u_chains.keys(), key=lambda vi: float(pos[vi, 0]))
        l_sorted = sorted(l_chains.keys(), key=lambda vi: float(pos[vi, 0]))
        for u_end, l_end, inward_x in ((u_sorted[0], l_sorted[0], +1.0), (u_sorted[-1], l_sorted[-1], -1.0)):
            cu = u_chains[u_end][1]  # CAVITY_UV chain only!
            cl = l_chains[l_end][1]
            hint = (inward_x, 0.0, 0.25)
            for k in range(len(cu) - 1):
                push_tri_oriented(cu[k], cu[k + 1], cl[k + 1], hint_n=hint)
                push_tri_oriented(cu[k], cl[k + 1], cl[k], hint_n=hint)
            push_tri_oriented(cu[-1], throat_upper, throat_lower, hint_n=hint)
            push_tri_oriented(cu[-1], throat_lower, cl[-1], hint_n=hint)

    # ---- 2. PHYSICAL 3D UPPER & LOWER INDIVIDUAL BODYPARTS3D TEETH + GINGIVAL GUM RIDGES ----
    tu0, tu1, tv0, tv1 = TEETH_UV
    gu0, gu1, gv0, gv1 = GUM_UV
    teeth_tpl = json.loads(LIVING_TEETH_TEMPLATE.read_text(encoding='utf-8'))

    def build_dental_arch(is_upper):
        """Builds a watertight gingival gum ridge (GUM_UV) plus all 14 individual BodyParts3D v4.0
        permanent tooth crowns (FJ1254..FJ1281, TEETH_UV 14-slot layout) seated cleanly behind closed lips."""
        sgn = +1.0 if is_upper else -1.0
        joint = head_slot if is_upper else jaw_slot
        rx = hw * (0.74 if is_upper else 0.66)
        rz_depth = 0.025 if is_upper else 0.023
        # Safely recessed behind the rounded vermilion lip roll (zero poke-through or slit glint at rest!);
        # lower dental arch sits 2.8 mm behind upper arch (natural anatomical overjet).
        z_apex = min(z_front - 0.0076, z_crease - 0.0052) - (0.0 if is_upper else 0.0028)
        y_edge = y0 + (-0.0030 if is_upper else -0.0076)
        tooth_h = 0.0080 if is_upper else 0.0054
        gum_h = 0.0056 if is_upper else 0.0028
        thick = 0.0038 if is_upper else 0.0034
        root_z_in = -0.0018 if is_upper else -0.0040

        # 2a. Continuous gingival gum collar tucked cleanly behind the tooth necks (remains visible if a tooth is missing!)
        n_u = 24
        g_prof = [
            (tooth_h * 0.72 + gum_h, root_z_in,            0.06, (0.0, sgn * 0.25, 0.96)),
            (tooth_h * 0.68,         -0.0008,              0.52, (0.0, sgn * 0.04, 0.99)),
            (tooth_h * 0.56,         -0.0014,              0.92, (0.0, -sgn * 0.55, 0.82)),
            (tooth_h * 0.56,         -0.0014 - thick,      0.72, (0.0, -sgn * 0.72, -0.68)),
            (tooth_h * 0.72 + gum_h, root_z_in - thick,    0.12, (0.0, sgn * 0.15, -0.98)),
        ]
        g_grid = []
        for iu in range(n_u + 1):
            frac = iu / n_u
            ang = -math.pi * 0.48 + frac * (math.pi * 0.96)
            sa, ca = math.sin(ang), math.cos(ang)
            cx = x_mid + rx * sa
            cz = z_apex - rz_depth * (1.0 - ca)
            nlen = math.hypot(sa, ca)
            nx_out, nz_out = sa / nlen, ca / nlen
            smile_arc = (0.0016 * (sa * sa)) if is_upper else (-0.0009 * (sa * sa))
            col_v = []
            u_g = gu0 + (0.12 + 0.76 * frac) * (gu1 - gu0)
            for h_off, rad_off, vg_f, (_, ny_p, nz_p) in g_prof:
                px = cx + nx_out * rad_off
                pz = cz + nz_out * rad_off
                py = y_edge + smile_arc + sgn * h_off
                col_v.append(push_v((px, py, pz), (nx_out * nz_p, ny_p, nz_out * nz_p), (u_g, gv0 + vg_f * (gv1 - gv0)), joint, 1.0))
            g_grid.append(col_v)
        n_gp = len(g_prof)
        for iu in range(n_u):
            for ip in range(n_gp):
                ip_n = (ip + 1) % n_gp
                push_tri_oriented(g_grid[iu][ip], g_grid[iu][ip_n], g_grid[iu + 1][ip])
                push_tri_oriented(g_grid[iu + 1][ip], g_grid[iu][ip_n], g_grid[iu + 1][ip_n])

        # 2b. All 14 individual BodyParts3D medical teeth (real sculpted crowns, cusps, canines & interdental embrasures!)
        arch_meta = teeth_tpl['upper'] if is_upper else teeth_tpl['lower']
        sx = min(0.98, (hw * (0.86 if is_upper else 0.76)) / max(arch_meta['halfW'], 0.015))
        sz = min(0.95, (0.030 if is_upper else 0.028) / max(arch_meta['depth'], 0.015))
        sy = min(0.92, sx * (0.94 if is_upper else 0.86))
        slot_w = (tu1 - tu0) / 14.0
        v_band0, v_band1 = (0.904, 0.982) if is_upper else (0.814, 0.892)
        # Strict anterior clearance envelope so ZERO teeth ever clip through closed lips or thin chin creases!
        z_cap_front = min(z_front - 0.0056, z_crease - 0.0036) - (0.0 if is_upper else 0.0022)

        for tooth in teeth_tpl['teeth']:
            if bool(tooth['isUpper']) != is_upper:
                continue
            slot_i = int(tooth['slot'])
            u_slot0 = tu0 + (slot_i + 0.12) * slot_w
            u_slot_span = 0.76 * slot_w
            v_map = []
            for p_rel, n_rel, uv_loc in zip(tooth['pos'], tooth['nrm'], tooth['uvLocal']):
                px = x_mid + p_rel[0] * sx
                py = y_edge + p_rel[1] * sy
                pz = z_apex + p_rel[2] * sz
                # Gently tuck any deep lower cervical neck backward away from thin labiomental chin creases
                if not is_upper and uv_loc[1] < 0.35:
                    pz -= (0.35 - uv_loc[1]) * 0.0055
                # Guarantee strict lip-clearance cap along the horseshoe front
                x_rel_n = min(1.0, abs(px - x_mid) / max(hw * 1.05, 0.015))
                z_env = z_cap_front - 0.0085 * (x_rel_n * x_rel_n)
                if pz > z_env:
                    pz = z_env
                nx, ny, nz = n_rel[0] / sx, n_rel[1] / sy, n_rel[2] / sz
                u_t = u_slot0 + uv_loc[0] * u_slot_span
                v_t = v_band0 + uv_loc[1] * (v_band1 - v_band0)
                v_map.append(push_v((px, py, pz), (nx, ny, nz), (u_t, v_t), joint, 1.0))
            t_idx = tooth['idx']
            for k in range(0, len(t_idx), 3):
                push_tri_oriented(v_map[t_idx[k]], v_map[t_idx[k + 1]], v_map[t_idx[k + 2]])

    build_dental_arch(True)
    build_dental_arch(False)

    # ---- 3. PHYSICAL 3D TONGUE (broad soft rounded cushion resting low inside lower jaw, OUTWARD-CCW VERIFIED) ----
    tgu0, tgu1, tgv0, tgv1 = TONGUE_UV
    tg_rx = hw * 0.56
    tg_len = 0.032
    tg_z_tip = min(z_front - 0.0135, z_crease - 0.0105)
    tg_y_base = y0 - 0.0112
    tg_rows = 8
    tg_cols = 10
    tg_grid = []
    for ir in range(tg_rows + 1):
        v_f = ir / tg_rows
        # Broad natural rounded U-tongue tip (NEVER a pointy V-triangle!)
        w_f = math.sqrt(min(1.0, 0.28 + 0.72 * math.sin(min(1.0, v_f * 1.45 + 0.18) * math.pi * 0.55)))
        z_r = tg_z_tip - v_f * tg_len
        arch_y = 0.0032 * math.sin(v_f * math.pi * 0.85)
        row_v = []
        for ic in range(tg_cols + 1):
            u_f = ic / tg_cols
            ux_c = (u_f - 0.5) * 2.0
            px = x_mid + ux_c * tg_rx * w_f
            dome = math.sqrt(max(0.0, 1.0 - ux_c * ux_c))
            sulcus = -0.0006 * math.exp(-((ux_c / 0.22) ** 2)) * (1.0 - v_f * 0.5)
            py = tg_y_base + (arch_y + 0.0032 * dome + sulcus) * (0.45 + 0.55 * w_f)
            pz = z_r - 0.0042 * (ux_c * ux_c) * (1.0 - 0.65 * v_f)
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
            push_tri_oriented(a, b, d)
            push_tri_oriented(b, c, d)

    print(
        f"  [oral-parts] built rolled vermilion lip + UV-isolated cavity + CCW teeth + tongue: "
        f"+{len(add_pos)} verts, +{len(add_idx)//3} tris (auto-oriented {flipped_tris[0]} tris)"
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

    # 1. INDIVIDUAL 28-TOOTH ENAMEL ATLAS (14 horizontal tooth slots x 2 vertical bands: lower v=[0..0.48], upper v=[0.52..1.0])
    def teeth_fn(u, v):
        u_c = (u - 0.5) * 2.0  # -1..+1 across arch (right M2 .. center .. left M2)
        slot_coord = u * 14.0
        tooth_f = slot_coord - np.floor(slot_coord)
        # Map vertical v into per-band crown_t [0 = cervical neck .. 1 = incisal/occlusal enamel tip]
        crown_t = np.where(v >= 0.50, np.clip((v - 0.52) / 0.46, 0.0, 1.0), np.clip((v - 0.01) / 0.46, 0.0, 1.0))
        # Subtle inter-dental contact shadowing near mesial/distal margins of each individual tooth
        seam_d = np.minimum(tooth_f, 1.0 - tooth_f)
        inter_dental = 1.0 - np.clip(seam_d / 0.16, 0.0, 1.0)
        inter_dental = inter_dental * inter_dental

        # Natural grounded 1550 ivory enamel (warm cervical dentin near gumline -> crisp pearl-ivory enamel crown)
        enamel_cerv = linear_from_srgb(np.array([0.66, 0.58, 0.45], dtype=np.float32))[None, None, :]
        enamel_mid = linear_from_srgb(np.array([0.82, 0.77, 0.67], dtype=np.float32))[None, None, :]
        enamel_tip = linear_from_srgb(np.array([0.86, 0.83, 0.76], dtype=np.float32))[None, None, :]
        t_mid = smoothstep(0.08, 0.55, crown_t)[..., None]
        t_tip = smoothstep(0.65, 0.98, crown_t)[..., None]
        tooth_col = enamel_cerv * (1.0 - t_mid) + enamel_mid * t_mid
        tooth_col = tooth_col * (1.0 - t_tip * 0.45) + enamel_tip * (t_tip * 0.45)
        # Gentle posterior buccal-corridor shading so front 8-10 teeth catch crisp light while back molars recede naturally
        molar_ao = np.maximum(0.18, 1.0 - 0.74 * (u_c * u_c))[..., None]
        return tooth_col * molar_ao * (1.0 - 0.34 * inter_dental[..., None])

    # 1b. INTACT GINGIVAL GUM COLLAR (moist dusky rose mucosa visible behind missing-tooth gaps!)
    def gum_fn(u, v):
        u_c = (u - 0.5) * 2.0
        gum_deep = linear_from_srgb(np.array([0.24, 0.09, 0.09], dtype=np.float32))[None, None, :]
        gum_base = linear_from_srgb(np.array([0.44, 0.19, 0.18], dtype=np.float32))[None, None, :]
        t = smoothstep(0.05, 0.78, v)[..., None]
        molar_ao = np.maximum(0.35, 1.0 - 0.55 * (u_c * u_c))[..., None]
        return (gum_deep * (1.0 - t) + gum_base * t) * molar_ao

    # 2. TONGUE (moist muted rose-plum nestled deeply in oral shadow)
    def tongue_fn(u, v):
        u_c = (u - 0.5) * 2.0
        tip_col = linear_from_srgb(np.array([0.33, 0.14, 0.14], dtype=np.float32))[None, None, :]
        back_col = linear_from_srgb(np.array([0.07, 0.025, 0.025], dtype=np.float32))[None, None, :]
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
    paint_rect(GUM_UV, gum_fn)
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

    # 2. Identify head/face/cranium vertices (exclude eyeball spheres, exclude shoulders/trunk below mid-neck)
    face_y_min = float(minfo['y_seam0'] - 0.110)
    face_y_max = float(fp[:, 1].max() + 0.05)
    # Include the entire cranium & upper neck above face_y_min (so zero neck_01/neck_02 bleed survives on forehead/scalp/lips/eyelids!)
    has_head_or_face = np.zeros(n_face, dtype=np.float32)
    for k in range(4):
        jk = jnt[:n_face, k]
        wk = wgt[:n_face, k]
        has_head_or_face += np.where((jk >= head_s) & (jk <= brow_r_s), wk, 0.0)

    cand_mask = (~is_eye_sphere) & ((has_head_or_face > 0.08) | (fp[:, 1] > minfo['y_seam0'] - 0.035)) & (fp[:, 1] > face_y_min) & (fp[:, 1] < face_y_max)
    cand = np.nonzero(cand_mask)[0]

    # Smooth anatomical head/face lock mask: strictly 1.000 across the ENTIRE face, lips, chin front, eyes,
    # eyelids, brows, ears & cranium (ZERO neck_01/neck_02 weight bleed — eliminates Idle/lookYaw staircase tears!),
    # tapering C1-smoothly down to 0.0 ONLY below the jawline into the throat & nape!
    front_blend = smoothstep(p_jaw[2] - 0.040, p_jaw[2] - 0.005, fp[cand, 2])
    lock_y_front = smoothstep(minfo['y_seam0'] - 0.092, minfo['y_seam0'] - 0.044, fp[cand, 1])
    lock_y_back = smoothstep(minfo['y_seam0'] - 0.058, minfo['y_seam0'] - 0.015, fp[cand, 1])
    face_head_lock = front_blend * lock_y_front + (1.0 - front_blend) * lock_y_back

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
    # Smooth zygomaticus/risorius pull centered on the lateral commissures (kept cleanly clear of x=0..0.38*hw
    # so the central lower lip retains a broad flat-bottomed U-arch without any V-pinch at the midline!)
    d_cl = np.sqrt(((fp[cand, 0] - (cl_pos[0] + 0.002)) / 0.0205) ** 2 + ((fp[cand, 1] - (cl_pos[1] + 0.002)) / 0.0150) ** 2 + ((fp[cand, 2] - cl_pos[2]) / 0.026) ** 2)
    d_cr = np.sqrt(((fp[cand, 0] - (cr_pos[0] - 0.002)) / 0.0205) ** 2 + ((fp[cand, 1] - (cr_pos[1] + 0.002)) / 0.0150) ** 2 + ((fp[cand, 2] - cr_pos[2]) / 0.026) ** 2)
    w_cor_l = np.exp(-1.50 * d_cl * d_cl) * 0.84 * smoothstep(x_mid + hw * 0.25, x_mid + hw * 0.72, fp[cand, 0])
    w_cor_r = np.exp(-1.50 * d_cr * d_cr) * 0.84 * smoothstep(x_mid - hw * 0.25, x_mid - hw * 0.72, fp[cand, 0])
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
        # Strictly zero neck_01/neck_02 & body joints across the entire face/cranium (face_head_lock == 1.0),
        # while smoothly handing off to original neck weights strictly below the jawline into the throat!
        neck_keep = max(0.0, 1.0 - float(face_head_lock[ci]))
        non_head = []
        non_head_sum = 0.0
        if neck_keep > 1e-4:
            for k in range(4):
                jk = int(jnt[vi, k])
                wk = float(wgt[vi, k]) * neck_keep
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
    if bridged > 0:
        raise RuntimeError(f"Lip-zone jaw-bridging audit FAILED: bridged={bridged} (expected 0)")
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
    lip_spread = expr.get('lip_spread', 0.0)
    lip_press = expr.get('lip_press', 0.0)

    # Exact mirror of js/wgsl/crew-continuum.js: per-model millimeter-calibrated mandible opening + 52% corner coupling
    p_jaw = jpos['FACIAL_C_Jaw']
    p_ll = jpos['FACIAL_C_LipLower']
    jaw_lever = max(0.055, min(0.130, float(p_ll[2] - p_jaw[2])))
    eff_jaw = max(0.0, min(1.0, jaw_open)) * (1.0 - 0.60 * max(0.0, min(1.0, lip_press)))
    jaw_ang = eff_jaw * (0.0114 / jaw_lever)
    M_jaw = rot_x_at(p_jaw, jaw_ang)
    M_jaw_cor = rot_x_at(p_jaw, jaw_ang * 0.52)
    mats[JOINT_INDEX['FACIAL_C_Jaw']] = M_jaw
    mats[JOINT_INDEX['FACIAL_C_LipLower']] = M_jaw @ trans(
        0.0,
        -eff_jaw * 0.0048 - smile * 0.0004 + frown * 0.0006 + lip_press * 0.0020,
        eff_jaw * 0.0024 + lip_round * 0.0026 - lip_press * 0.0010,
    )
    mats[JOINT_INDEX['FACIAL_C_LipUpper']] = trans(
        0.0,
        smile * 0.0032 + eff_jaw * 0.0014 * (1.0 - 0.60 * frown) - frown * 0.0018 - lip_press * 0.0018,
        lip_round * 0.0026 + smile * 0.0005 - lip_press * 0.0008,
    )
    smile_damp = 1.0 - 0.45 * eff_jaw
    frown_damp = 1.0 - 0.35 * eff_jaw
    round_in = lip_round * (1.0 - 0.40 * eff_jaw)
    dx_c = smile * 0.0052 + lip_spread * 0.0026 - frown * 0.0015 - round_in * 0.0016
    dy_c = smile * 0.0074 * smile_damp - frown * 0.0052 * frown_damp
    dz_c = -smile * 0.0044 - lip_spread * 0.0015 + lip_round * 0.0022
    mats[JOINT_INDEX['FACIAL_L_LipCorner']] = M_jaw_cor @ trans(+dx_c, dy_c, dz_c)
    mats[JOINT_INDEX['FACIAL_R_LipCorner']] = M_jaw_cor @ trans(-dx_c, dy_c, dz_c)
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

    # 1. Exact position-consistent topological lip fissure split
    s_pos, s_nrm, s_uv, s_jnt, s_wgt, s_reg, s_col0, s_idx, u_edges, l_edges = split_lip_seam(
        pos, nrm, uv, jnt, wgt, reg, col0, idx, minfo
    )

    # 2. Refine facial joint weights FIRST on the split head/face/rim mesh (STRICT ZERO neck_01/neck_02 bleed
    #    anywhere on lips, eyelids, cheeks, or cranium; 3D eyeballs -> FACIAL_L/R_Eye; broad U-arch mandible!)
    s_jnt, s_wgt = refine_facial_weights(s_pos, s_nrm, s_uv, s_jnt, s_wgt, s_idx, len(s_pos), minfo)

    # 3. Build rounded Face-UV vermilion lip roll (copying exact refined rim weights!) + UV-isolated
    #    watertight dark oral cavity + CCW-verified upper/lower dental arches & physical 3D tongue
    m_pos, m_nrm, m_uv, m_jnt, m_wgt, m_reg, m_idx = build_oral_cavity_teeth_tongue(
        s_pos, s_nrm, s_uv, s_jnt, s_wgt, s_reg, u_edges, l_edges, minfo
    )

    all_pos = np.concatenate([s_pos, m_pos], axis=0)
    all_nrm = np.concatenate([s_nrm, m_nrm], axis=0)
    all_uv = np.concatenate([s_uv, m_uv], axis=0)
    all_jnt = np.concatenate([s_jnt, m_jnt], axis=0)
    all_wgt = np.concatenate([s_wgt, m_wgt], axis=0)
    all_reg = np.concatenate([s_reg, m_reg], axis=0)
    all_idx = np.concatenate([s_idx, m_idx], axis=0)

    # Hard quality audit: zero UV-atlas jump tris, zero mixed SKIN/ORAL region tris, zero neck weights on lips/eyes!
    tris_all = all_idx.reshape(-1, 3)
    x_mid, y0, hw, z_cr = minfo['x_mid'], minfo['y_seam0'], minfo['open_half_w'], minfo['z_crease']
    tc = all_pos[tris_all].mean(axis=1)
    m_tri_box = (np.abs(tc[:, 0] - x_mid) < hw * 1.35) & (np.abs(tc[:, 1] - y0) < 0.024) & (tc[:, 2] > z_cr - 0.050)
    mt = tris_all[m_tri_box]
    du_t = np.maximum(np.abs(all_uv[mt[:, 0], 0] - all_uv[mt[:, 1], 0]),
                      np.maximum(np.abs(all_uv[mt[:, 1], 0] - all_uv[mt[:, 2], 0]),
                                 np.abs(all_uv[mt[:, 2], 0] - all_uv[mt[:, 0], 0])))
    dv_t = np.maximum(np.abs(all_uv[mt[:, 0], 1] - all_uv[mt[:, 1], 1]),
                      np.maximum(np.abs(all_uv[mt[:, 1], 1] - all_uv[mt[:, 2], 1]),
                                 np.abs(all_uv[mt[:, 2], 1] - all_uv[mt[:, 0], 1])))
    uv_jumps = int(((du_t > 0.15) | (dv_t > 0.20)).sum())
    in_oral_uv = (all_uv[:, 0] >= MOUTH_U_MIN - 0.005) & (all_uv[:, 0] <= MOUTH_U_MAX + 0.005) & (all_uv[:, 1] >= MOUTH_V_MIN - 0.005)
    o_mt = in_oral_uv[mt]
    mixed_oral = int((o_mt.any(axis=1) & (~o_mt).any(axis=1)).sum())
    w_neck_all = np.sum(np.where((all_jnt == JOINT_INDEX['neck_01']) | (all_jnt == JOINT_INDEX['neck_02']), all_wgt, 0.0), axis=1)
    lip_v = (np.abs(all_pos[:, 0] - x_mid) < hw * 1.2) & (np.abs(all_pos[:, 1] - y0) < 0.018) & (all_pos[:, 2] > z_cr - 0.030)
    eye_v = (np.abs(all_pos[:, 0] - x_mid) < 0.058) & (all_pos[:, 1] > y0 + 0.042) & (all_pos[:, 1] < y0 + 0.095) & (all_pos[:, 2] > z_cr - 0.040)
    neck_on_lips = int((w_neck_all[lip_v] > 1e-4).sum())
    neck_on_eyes = int((w_neck_all[eye_v] > 1e-4).sum())
    print(f"  [audit] mouth uvJumpTris={uv_jumps}, mixedFaceOralUV={mixed_oral}, neckOnLips={neck_on_lips}, neckOnEyes={neck_on_eyes}")
    if uv_jumps > 0 or mixed_oral > 0 or neck_on_lips > 0 or neck_on_eyes > 0:
        raise RuntimeError(
            f"Mouth quality audit FAILED: uvJumpTris={uv_jumps}, mixedFaceOralUV={mixed_oral}, "
            f"neckOnLips={neck_on_lips}, neckOnEyes={neck_on_eyes}"
        )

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
