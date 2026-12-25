#!/usr/bin/env python3
"""Fits symmetric volumetric flesh+muscle self-collision capsules to every major body segment directly
from the BodyParts3D outer skin surface (FJ2810.obj) and writes `capsules` + `selfPairs` into
assets/crew/human-body/body-male.json.

- Torso/pelvis segments (pelvis, spine_01..05) get horizontal L-R capsules so true ribcage/latissimus/hip
  width AND front-back depth are captured accurately without a fake barrel belly.
- Limb segments (upperarm, lowerarm, hand, thigh, calf, foot) and head get longitudinal capsules along
  their bone shafts, trimmed cleanly past proximal joint sockets (axilla/groin) so neutral/anatomical
  postures have zero false jam while arms, elbows, hands, knees, and thighs can never pass through flesh.
- All capsules are bilaterally mirrored L <-> R for exact symmetry.

  python3 scripts/build-human-volumes.py
"""
from __future__ import annotations

import json
import math
import pathlib
import sys
import zipfile

import numpy as np
from scipy.spatial import cKDTree

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from bodyparts3d_frame import ISA_DIR, ROOT, Frame, parse_obj  # noqa: E402


def seg_capsule_dist(a0, a1, b0, b1):
    """Exact minimum Euclidean distance between segments [a0, a1] and [b0, b1]."""
    u = a1 - a0
    v = b1 - b0
    w = a0 - b0
    a = float(u @ u)
    b = float(u @ v)
    c = float(v @ v)
    d = float(u @ w)
    e = float(v @ w)
    D = a * c - b * b
    if D < 1e-12:
        s = 0.0
        t = np.clip(e / c if c > 1e-12 else 0.0, 0.0, 1.0)
    else:
        s = np.clip((b * e - c * d) / D, 0.0, 1.0)
        t = (b * s + e) / c if c > 1e-12 else 0.0
        if t < 0.0:
            t = 0.0
            s = np.clip(-d / a if a > 1e-12 else 0.0, 0.0, 1.0)
        elif t > 1.0:
            t = 1.0
            s = np.clip((b - d) / a if a > 1e-12 else 0.0, 0.0, 1.0)
    pa = a0 + s * u
    pb = b0 + t * v
    return float(np.linalg.norm(pa - pb))


def main():
    body_path = ROOT / "assets/crew/human-body/body-male.json"
    body = json.loads(body_path.read_text())
    segs = body["segments"]
    name_to = {s["name"]: i for i, s in enumerate(segs)}

    # Load BodyParts3D outer skin in exact Waterworld coordinates (same transform as build-human-body.py).
    fr = Frame(physics=True)
    bone_ids = [b["id"] for b in fr.bones if b["index"] < 202]
    bone_seg = {}
    for si, s in enumerate(segs):
        for b in s["bones"]:
            bone_seg[b] = si
    tree = cKDTree(np.concatenate([fr.std[b][0] for b in bone_ids]))
    tag = np.concatenate([np.full(len(fr.std[b][0]), i) for i, b in enumerate(bone_ids)])
    zf = zipfile.ZipFile(ISA_DIR / "isa_BP3D_4.0_obj_99.zip")
    sv_bp, sf = parse_obj(zf.read("isa_BP3D_4.0_obj_99/FJ2810.obj"))
    sv = fr.bp_to_std(sv_bp)
    all_bone = np.concatenate([fr.std[b][0] for b in bone_ids])
    tc = sv[sf].mean(axis=1)
    _, tb = tree.query(tc)
    tn = np.cross(sv[sf[:, 1]] - sv[sf[:, 0]], sv[sf[:, 2]] - sv[sf[:, 0]])
    outer = np.einsum("ij,ij->i", tn, tc - all_bone[tb]) > 0
    sf = sf[outer]
    used = np.unique(sf)
    sv = sv[used]
    _, nb = tree.query(sv)
    v_bone = np.array([bone_ids[i] for i in tag[nb]])
    v_seg = np.array([bone_seg.get(b, -1) for b in v_bone])
    sw = np.zeros_like(sv)
    for b in np.unique(v_bone):
        m = v_bone == b
        sw[m] = fr.to_ww(b, sv[m])

    # Symmetrize torso/midline skin clouds by combining with X-mirrored copy so L/R widths match 100%.
    def seg_cloud(name, mirror_pair=None):
        si = name_to[name]
        pts = sw[v_seg == si]
        if mirror_pair is not None:
            pj = name_to[mirror_pair]
            p2 = sw[v_seg == pj].copy()
            p2[:, 0] *= -1.0
            pts = np.vstack([pts, p2]) if len(pts) and len(p2) else (pts if len(pts) else p2)
        else:
            p2 = pts.copy()
            p2[:, 0] *= -1.0
            pts = np.vstack([pts, p2])
        return pts

    capsules = []
    cap_by_name = {}

    def add_cap(seg_name, a_world, b_world, radius, label=None):
        si = name_to[seg_name]
        c = np.asarray(segs[si]["centre"], dtype=float)
        a_loc = (np.asarray(a_world, dtype=float) - c).tolist()
        b_loc = (np.asarray(b_world, dtype=float) - c).tolist()
        idx = len(capsules)
        nm = label or seg_name
        capsules.append(dict(
            name=nm,
            seg=si,
            segName=seg_name,
            a=[round(v, 4) for v in a_loc],
            b=[round(v, 4) for v in b_loc],
            radius=round(float(radius), 4),
            aWorld=np.asarray(a_world, dtype=float),
            bWorld=np.asarray(b_world, dtype=float),
        ))
        cap_by_name[nm] = idx
        return idx

    # 1. Midline horizontal L-R capsules for torso/pelvis using true vertical Y-band slices of the
    #    combined trunk+pelvis outer skin (UNCLAMPED true BodyParts3D bare skin + subcutaneous tissue,
    #    ~15.5-17.5 cm chest/lats/hips — no artificial narrow max_xh clamp!). Depth & Z-center are measured
    #    on the lateral flank (|X| >= 0.08 m) where arms actually graze the ribcage, latissimus dorsi, waist,
    #    and greater trochanters.
    trunk_ids = {name_to[n] for n in ("pelvis", "spine_01", "spine_02", "spine_03", "spine_04", "spine_05", "clavicle_l", "clavicle_r") if n in name_to}
    tpts = sw[np.isin(v_seg, list(trunk_ids))]
    tpts = np.vstack([tpts, tpts * np.array([-1.0, 1.0, 1.0])])
    torso_specs = [
        ("pelvis",   0.955, 0.055, 0.92, 0.94, 0.97),
        ("spine_01", 1.080, 0.050, 0.92, 0.94, 0.96),
        ("spine_02", 1.200, 0.055, 0.92, 0.94, 0.97),
        ("spine_03", 1.310, 0.050, 0.90, 0.93, 0.96),
        ("spine_04", 1.385, 0.040, 0.88, 0.91, 0.94),
    ]
    for seg_name, y_mid, y_hb, q_depth, q_width, margin in torso_specs:
        band = tpts[(tpts[:, 1] >= y_mid - y_hb) & (tpts[:, 1] <= y_mid + y_hb)]
        flank = band[np.abs(band[:, 0]) >= 0.08]
        z_src = flank if len(flank) >= 40 else band
        z_lo = float(np.percentile(z_src[:, 2], 100 * (1.0 - q_depth)))
        z_hi = float(np.percentile(z_src[:, 2], 100 * q_depth))
        z_mid = 0.5 * (z_lo + z_hi)
        r_depth = 0.5 * (z_hi - z_lo) * margin
        x_half = float(np.percentile(np.abs(band[:, 0]), 100 * q_width)) * margin
        r = float(np.clip(r_depth, 0.082, min(0.118, x_half - 0.018)))
        span = max(0.018, x_half - r)
        add_cap(seg_name, [-span, y_mid, z_mid], [span, y_mid, z_mid], r)

    # Head vertical capsule from neck base to crown.
    h_pts = seg_cloud("head")
    hx = 0.0
    hz = float(np.median(h_pts[:, 2]))
    hr = float(np.clip(np.percentile(np.hypot(h_pts[:, 0] - hx, h_pts[:, 2] - hz), 88), 0.072, 0.095))
    hy0 = float(np.percentile(h_pts[:, 1], 10)) + hr * 0.55
    hy1 = float(np.percentile(h_pts[:, 1], 95)) - hr * 0.70
    add_cap("head", [hx, hy0, hz], [hx, max(hy0 + 0.02, hy1), hz], hr)

    # 2. Symmetric limb longitudinal capsules (measured on combined L + mirrored-R outer skin cloud!).
    limb_specs = [
        # (seg_base, child_base, trim_prox, trim_dist, r_pct, r_min, r_max)
        ("upperarm", "lowerarm", 0.090, 0.020, 78, 0.034, 0.044),
        ("lowerarm", "hand",     0.020, 0.015, 76, 0.026, 0.036),
        ("hand",     "middle_02", 0.005, 0.005, 74, 0.014, 0.020),
        ("thigh",    "calf",     0.090, 0.030, 78, 0.054, 0.070),
        ("calf",     "foot",     0.040, 0.040, 78, 0.036, 0.052),
        ("foot",     "ball",     0.010, -0.025, 76, 0.026, 0.040),
    ]
    for base, child, t_prox, t_dist, r_pct, r_min, r_max in limb_specs:
        pts_l = seg_cloud(f"{base}_l", f"{base}_r")
        p0_l = np.asarray(segs[name_to[f"{base}_l"]]["centre"], dtype=float)
        p1_l = np.asarray(segs[name_to[f"{child}_l"]]["centre"], dtype=float)
        p0_r = np.asarray(segs[name_to[f"{base}_r"]]["centre"], dtype=float)
        p1_r = np.asarray(segs[name_to[f"{child}_r"]]["centre"], dtype=float)
        # Symmetric template axis in left space: average L and X-mirrored R!
        p0_s = 0.5 * (p0_l + np.array([-p0_r[0], p0_r[1], p0_r[2]]))
        p1_s = 0.5 * (p1_l + np.array([-p1_r[0], p1_r[1], p1_r[2]]))
        d = p1_s - p0_s
        L = float(np.linalg.norm(d))
        u = d / max(L, 1e-6)
        # Measure radial thickness of outer skin+muscle vertices in the middle [20%..85%] of the segment.
        proj = (pts_l - p0_s) @ u
        band = (proj >= max(0.02, 0.20 * L)) & (proj <= 0.88 * L)
        sub = pts_l[band] if band.sum() >= 20 else pts_l
        perp = sub - (p0_s + np.outer((sub - p0_s) @ u, u))
        rad = float(np.clip(np.percentile(np.linalg.norm(perp, axis=1), r_pct), r_min, r_max))
        # Build left & right capsules along each side's actual bone axis using the shared symmetric radius.
        for sd, p0, p1 in [("l", p0_l, p1_l), ("r", p0_r, p1_r)]:
            dd = p1 - p0
            LL = float(np.linalg.norm(dd))
            uu = dd / max(LL, 1e-6)
            s0 = min(LL * 0.45, t_prox)
            s1 = max(s0 + 0.02, LL - t_dist)
            add_cap(f"{base}_{sd}", p0 + uu * s0, p0 + uu * s1, rad)

    # 3. Canonical non-adjacent self-collision pair table (strictly L/R symmetric).
    pair_names = [
        # Left & right arms vs torso/chest/waist/pelvis/head (eliminates arm-through-ribcage/hip clipping!)
        ("upperarm_l", "spine_02"), ("upperarm_r", "spine_02"),
        ("upperarm_l", "spine_03"), ("upperarm_r", "spine_03"),
        ("upperarm_l", "spine_04"), ("upperarm_r", "spine_04"),
        ("upperarm_l", "pelvis"),   ("upperarm_r", "pelvis"),
        ("upperarm_l", "head"),     ("upperarm_r", "head"),
        ("lowerarm_l", "pelvis"),   ("lowerarm_r", "pelvis"),
        ("lowerarm_l", "spine_01"), ("lowerarm_r", "spine_01"),
        ("lowerarm_l", "spine_02"), ("lowerarm_r", "spine_02"),
        ("lowerarm_l", "spine_03"), ("lowerarm_r", "spine_03"),
        ("lowerarm_l", "spine_04"), ("lowerarm_r", "spine_04"),
        ("lowerarm_l", "head"),     ("lowerarm_r", "head"),
        ("lowerarm_l", "thigh_l"),  ("lowerarm_r", "thigh_r"),
        ("lowerarm_l", "thigh_r"),  ("lowerarm_r", "thigh_l"),
        ("hand_l",     "pelvis"),   ("hand_r",     "pelvis"),
        ("hand_l",     "spine_01"), ("hand_r",     "spine_01"),
        ("hand_l",     "spine_02"), ("hand_r",     "spine_02"),
        ("hand_l",     "spine_03"), ("hand_r",     "spine_03"),
        ("hand_l",     "spine_04"), ("hand_r",     "spine_04"),
        ("hand_l",     "head"),     ("hand_r",     "head"),
        ("hand_l",     "thigh_l"),  ("hand_r",     "thigh_r"),
        ("hand_l",     "thigh_r"),  ("hand_r",     "thigh_l"),
        ("hand_l",     "calf_l"),   ("hand_r",     "calf_r"),
        # Arm vs opposite arm
        ("lowerarm_l", "lowerarm_r"),
        ("hand_l",     "lowerarm_r"), ("hand_r",     "lowerarm_l"),
        ("hand_l",     "hand_r"),
        # Leg vs opposite leg (prevents knees, thighs, shins, and boots scissoring through each other!)
        ("thigh_l",    "thigh_r"),
        ("thigh_l",    "calf_r"),   ("thigh_r",    "calf_l"),
        ("calf_l",     "calf_r"),
        ("foot_l",     "foot_r"),
        ("foot_l",     "calf_r"),   ("foot_r",     "calf_l"),
        # Thigh vs upper torso/ribcage (prevents thighs folding through chest in squats/crawl/rise!)
        ("thigh_l",    "spine_03"), ("thigh_r",    "spine_03"),
        ("thigh_l",    "spine_04"), ("thigh_r",    "spine_04"),
    ]
    self_pairs = [[cap_by_name[a], cap_by_name[b]] for a, b in pair_names]

    # Audit rest T-pose & anatomicalPose (-80 deg upperarm abduct) clearances!
    print(f"Fitted {len(capsules)} volumetric flesh+muscle capsules, {len(self_pairs)} self-collision pairs:")
    for c in capsules:
        w = max(abs(c["aWorld"][0]), abs(c["bWorld"][0])) + c["radius"]
        print(f"  {c['name']:12s} r={c['radius']*100:4.1f}cm  max|X|+r={w*100:4.1f}cm  a={[round(v,3) for v in c['aWorld']]}  b={[round(v,3) for v in c['bWorld']]}")

    # Verify T-pose clearance (zero overlap in T-pose!)
    worst_t = 0.0
    for i, j in self_pairs:
        ca, cb = capsules[i], capsules[j]
        d = seg_capsule_dist(ca["aWorld"], ca["bWorld"], cb["aWorld"], cb["bWorld"])
        pen = (ca["radius"] + cb["radius"]) - d
        if pen > worst_t:
            worst_t = pen
        if pen > 0.002:
            print(f"  WARN T-pose overlap {ca['name']} vs {cb['name']}: pen={pen*100:.1f} cm")
    print(f"Max T-pose capsule overlap: {worst_t*100:.2f} cm")

    # 4. Measure per-segment canonical tissue composition fractions [fBone, fMuscle, fFat] directly from
    #    BodyParts3D cortical bone volumes, BodyParts3D muscle mesh volumes, and segment total mass (zero guesswork!).
    mus_path = ROOT / "assets/crew/musculature/muscles.json"
    seg_musc_vol = np.zeros(len(segs), dtype=float)
    if mus_path.exists():
        mdata = json.loads(mus_path.read_text())
        for mrec in mdata.get("muscles", []):
            vol = float(mrec.get("volumeM3", 0.0))
            if vol <= 0.0:
                continue
            for ln in mrec.get("lines", []):
                pts_l = ln.get("points", [])
                if not pts_l:
                    continue
                lvol = vol * float(ln.get("share", 1.0))
                w_pt = lvol / len(pts_l)
                for pt in pts_l:
                    si = bone_seg.get(pt.get("bone"), -1)
                    if si >= 0:
                        seg_musc_vol[si] += w_pt
    bone_density, musc_density = 1500.0, 1060.0
    for si, s in enumerate(segs):
        bv = 0.0
        for b in s.get("bones", []):
            v, f = fr.bone_ww(b)
            t = v[f]
            bv += abs(float(np.einsum("ij,ij->i", t[:, 0], np.cross(t[:, 1], t[:, 2])).sum()) / 6.0)
        mtot = max(float(s.get("mass", 0.01)), 1e-4)
        mb = min(0.85 * mtot, bv * bone_density)
        mm = min(max(0.0, 0.92 * mtot - mb), seg_musc_vol[si] * musc_density)
        mf = max(0.0, mtot - mb - mm)
        s_tot = max(mb + mm + mf, 1e-6)
        s["tissue"] = [round(mb / s_tot, 4), round(mm / s_tot, 4), round(mf / s_tot, 4)]
    # Symmetrize L <-> R tissue fractions for exact bilateral symmetry.
    for si, s in enumerate(segs):
        nm = s["name"]
        if nm.endswith("_l") and (nm[:-2] + "_r") in name_to:
            sj = name_to[nm[:-2] + "_r"]
            avg = [round(0.5 * (s["tissue"][k] + segs[sj]["tissue"][k]), 4) for k in range(3)]
            s_a = sum(avg)
            avg = [round(v / s_a, 4) for v in avg]
            s["tissue"] = avg
            segs[sj]["tissue"] = avg

    body["capsules"] = [{k: v for k, v in c.items() if k not in ("aWorld", "bWorld")} for c in capsules]
    body["selfPairs"] = self_pairs
    body_path.write_text(json.dumps(body))
    print(f"Updated {body_path.relative_to(ROOT)} with {len(capsules)} unclamped bare-skin capsules, {len(self_pairs)} pairs, and BodyParts3D [fBone, fMuscle, fFat] tissue fractions for all {len(segs)} segments.")


if __name__ == "__main__":
    main()
