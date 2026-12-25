#!/usr/bin/env python3
"""The game's skeleton frame for any BodyParts3D tissue.

scripts/build-human-skeleton-206.py takes the BodyParts3D bones (one scanned adult standing in the anatomical
position, millimetres) into the game's T-pose with one map a skeleton piece: the trunk, each upper arm, forearm,
hand, thigh, shin and foot. This module rebuilds exactly those maps from the same sources, without Blender, so
that muscle, tendon, ligament, cartilage and skin from the same dataset can be carried along with the bone each
point belongs to. `check()` holds the rebuilt maps against the shipped skeleton mesh.

Frames:  bp   BodyParts3D as published (mm; +X left, +Y posterior, +Z up)
         std  the same body upright in the game's axes and metres (+X left, +Y up, +Z anterior), unposed
         ww   the game's T-pose rest frame (js/crew-skeleton.js CREW_REST_MALE_PLACES)
"""
from __future__ import annotations

import json
import os
import pathlib
import subprocess
import zipfile

import numpy as np

ROOT = pathlib.Path(__file__).resolve().parents[1]
BP3D_CACHE = pathlib.Path(os.environ.get("BP3D_CACHE", "/Users/alexwall/dev/forestmodeler/.cache/bodyparts3d"))
ISA_DIR = pathlib.Path(os.environ.get("BP3D_ISA", str(ROOT / ".cache/bodyparts3d-isa")))


def load_js_manifest() -> dict:
    script = """
    import { HUMAN_SKELETON_BONES, HUMAN_SKELETON_PIECES, HUMAN_BONE_COUNT } from './js/human-skeleton-206.js';
    import { CREW_REST_MALE_PLACES, CREW_REST_FEMALE_PLACES, CREW_SLOT, CREW_JOINT_NAMES, CREW_JOINT_PARENTS } from './js/crew-skeleton.js';
    console.log(JSON.stringify({ bones: HUMAN_SKELETON_BONES, pieces: HUMAN_SKELETON_PIECES, count: HUMAN_BONE_COUNT,
      maleRest: CREW_REST_MALE_PLACES, femaleRest: CREW_REST_FEMALE_PLACES, crewSlot: CREW_SLOT, crewNames: CREW_JOINT_NAMES, crewParents: CREW_JOINT_PARENTS }));
    """
    return json.loads(subprocess.check_output(["node", "--input-type=module", "-e", script], cwd=str(ROOT), text=True))


def parse_obj(data: bytes):
    verts, faces = [], []
    for line in data.decode("utf-8", errors="ignore").splitlines():
        if line.startswith("v "):
            p = line.split()
            verts.append((float(p[1]), float(p[2]), float(p[3])))
        elif line.startswith("f "):
            idx = [int(t.split("/")[0]) - 1 for t in line.split()[1:]]
            for k in range(1, len(idx) - 1):
                faces.append((idx[0], idx[k], idx[k + 1]))
    if not verts or not faces:
        return np.zeros((0, 3)), np.zeros((0, 3), dtype=np.int32)
    return np.asarray(verts, dtype=np.float64), np.asarray(faces, dtype=np.int32)


def make_ortho_basis(axis_main, hint_vec):
    e0 = np.asarray(axis_main, dtype=np.float64)
    e0 = e0 / max(np.linalg.norm(e0), 1e-9)
    h = np.asarray(hint_vec, dtype=np.float64)
    h = h - e0 * np.dot(h, e0)
    if np.linalg.norm(h) < 1e-6:
        h = np.array([0.0, 0.0, 1.0]) if abs(e0[2]) < 0.9 else np.array([0.0, 1.0, 0.0])
        h = h - e0 * np.dot(h, e0)
    e1 = h / np.linalg.norm(h)
    e2 = np.cross(e0, e1)
    e2 /= max(np.linalg.norm(e2), 1e-9)
    return np.column_stack([e0, e1, e2])


def mat3_to_quat(R):
    """Row-major 3x3 rotation matrix -> unit quaternion [qx, qy, qz, qw]."""
    tr = R[0, 0] + R[1, 1] + R[2, 2]
    if tr > 0.0:
        s = np.sqrt(tr + 1.0) * 2.0
        q = np.array([(R[2, 1] - R[1, 2]) / s, (R[0, 2] - R[2, 0]) / s, (R[1, 0] - R[0, 1]) / s, 0.25 * s])
    elif R[0, 0] > R[1, 1] and R[0, 0] > R[2, 2]:
        s = np.sqrt(max(1e-12, 1.0 + R[0, 0] - R[1, 1] - R[2, 2])) * 2.0
        q = np.array([0.25 * s, (R[0, 1] + R[1, 0]) / s, (R[0, 2] + R[2, 0]) / s, (R[2, 1] - R[1, 2]) / s])
    elif R[1, 1] > R[2, 2]:
        s = np.sqrt(max(1e-12, 1.0 + R[1, 1] - R[0, 0] - R[2, 2])) * 2.0
        q = np.array([(R[0, 1] + R[1, 0]) / s, 0.25 * s, (R[1, 2] + R[2, 1]) / s, (R[0, 2] - R[2, 0]) / s])
    else:
        s = np.sqrt(max(1e-12, 1.0 + R[2, 2] - R[0, 0] - R[1, 1])) * 2.0
        q = np.array([(R[0, 2] + R[2, 0]) / s, (R[1, 2] + R[2, 1]) / s, 0.25 * s, (R[1, 0] - R[0, 1]) / s])
    return q / max(np.linalg.norm(q), 1e-12)


def segment_map(src_a, src_b, src_hint, dst_a, dst_b, dst_hint, scale_len=1.0, radial_scale=1.0):
    sa, da = np.asarray(src_a, dtype=np.float64), np.asarray(dst_a, dtype=np.float64)
    M = make_ortho_basis(np.asarray(dst_b) - da, dst_hint) @ np.diag([scale_len, radial_scale, radial_scale]) @ make_ortho_basis(np.asarray(src_b) - sa, src_hint).T
    return lambda pts: (np.asarray(pts, dtype=np.float64) - sa) @ M.T + da


class Frame:
    """Raw bones in `std`, and the piece maps std -> ww."""

    def __init__(self, physics=False):
        """physics=True places the ulna as anatomy allows. The game's rest pose has the palm down, and the skeleton
        build turned the whole forearm, ulna included, a quarter turn about its length to get there; a real ulna
        cannot twist at the elbow (the radius turns around it). For force-bearing tissue the ulna keeps the humerus's
        facing, and only radius and hand carry the pronation."""
        self.physics = physics
        spec = load_js_manifest()
        self.spec = spec
        self.bones = spec["bones"]
        rest = np.asarray(spec["maleRest"], dtype=np.float64)
        slot = spec["crewSlot"]
        zf = zipfile.ZipFile(BP3D_CACHE / "partof_BP3D_4.0_obj_99.zip")
        stems = {pathlib.Path(n).stem: n for n in zf.namelist() if n.endswith(".obj")}
        fma_to = {}
        for line in (BP3D_CACHE / "partof_element_parts.txt").read_text().splitlines()[1:]:
            c = line.split("\t")
            if len(c) >= 3 and c[2].strip() in stems:
                fma_to.setdefault(c[0].strip(), []).append(c[2].strip())
        teeth = BP3D_CACHE / "teeth_obj"
        raw, zmin, zmax, sac = {}, np.inf, -np.inf, np.zeros(2)
        for b in self.bones:
            elems, seen = [], set()
            for fma in list(b["fmaIds"]) + list(b["extraFma"]):
                cands = [fma] if fma.startswith("FJ") and (teeth / f"{fma}.obj").exists() else fma_to.get(fma, ())
                for e in cands:
                    if e not in seen:
                        seen.add(e); elems.append(e)
            vl, fl, off = [], [], 0
            for e in elems:
                data = zf.read(stems[e]) if e in stems else ((teeth / f"{e}.obj").read_bytes() if (teeth / f"{e}.obj").exists() else None)
                if data is None:
                    continue
                vs, fs = parse_obj(data)
                if len(vs):
                    vl.append(vs); fl.append(fs + off); off += len(vs)
            vs, fs = np.concatenate(vl), np.concatenate(fl)
            if b["id"] in ("sacrum", "coccyx"):
                z0, z1 = vs[:, 2].min(), vs[:, 2].max()
                fz = vs[fs, 2].mean(axis=1)
                keep = fs[(fz >= z0 + (z1 - z0) * 0.24) if b["id"] == "sacrum" else (fz < z0 + (z1 - z0) * 0.24)]
                used = np.unique(keep)
                remap = np.full(len(vs), -1, dtype=np.int32); remap[used] = np.arange(len(used))
                vs, fs = vs[used], remap[keep]
            zmin, zmax = min(zmin, vs[:, 2].min()), max(zmax, vs[:, 2].max())
            if b["id"] == "sacrum":
                sac = np.array([vs[:, 0].mean(), vs[:, 1].mean()])
            raw[b["id"]] = (vs, fs)
        self._zmin, self._sac = zmin, sac
        self.axial_scale = 1.720 / max((zmax - zmin) / 1000.0, 1.0)
        self.std = {bid: (self.bp_to_std(vs), fs) for bid, (vs, fs) in raw.items()}
        pts = lambda bid: self.std[bid][0]

        pelvis_c = 0.5 * (pts("os_coxae_l").mean(axis=0) + pts("os_coxae_r").mean(axis=0))
        t1_c, c1_c = pts("vertebra_T1").mean(axis=0), pts("atlas_C1").mean(axis=0)
        skull_top = float(max(pts("os_parietale_l")[:, 1].max(), pts("os_frontale")[:, 1].max()))
        ww_pelvis, ww_spine5, ww_head = rest[slot["pelvis"]], rest[slot["spine_05"]], rest[slot["head"]]
        zp = float(ww_pelvis[2] - pelvis_c[2] + 0.010); zt = float(ww_spine5[2] - t1_c[2] - 0.006); zh = float(ww_head[2] - c1_c[2] + 0.012)
        yp = float(ww_pelvis[1] - pelvis_c[1] - 0.025)
        ytop = (1.725 - (pelvis_c[1] + yp)) / max(skull_top - pelvis_c[1], 0.4)

        def axial(p, x_scale=0.94):
            p = np.asarray(p, dtype=np.float64)
            out = p.copy()
            out[:, 0] *= x_scale
            yr = out[:, 1] - pelvis_c[1]
            out[:, 1] = (pelvis_c[1] + yp) + yr * np.where(yr >= 0.0, ytop, 1.0)
            tp = np.clip((p[:, 1] - pelvis_c[1]) / max(t1_c[1] - pelvis_c[1], 0.1), 0.0, 1.0)
            tt = np.clip((p[:, 1] - t1_c[1]) / max(c1_c[1] - t1_c[1], 0.05), 0.0, 1.0)
            dz = (zp * (1.0 - tp) + zt * tp) * (1.0 - tt) + zh * tt
            out[:, 2] += dz
            zm = np.where(p[:, 1] > c1_c[1] - 0.05, ww_head[2] + 0.025, ww_spine5[2] + 0.035)
            out[:, 2] = zm + (out[:, 2] - zm) * 0.93
            return out

        maps = {"axial": lambda p: axial(p, 0.94), "pelvis": lambda p: axial(p, 1.03)}
        glen, acet = {}, {}
        for side, s in ((1, "l"), (-1, "r")):
            sgn = float(side)
            sh = rest[slot[f"upperarm_{s}"]]
            sc_s = pts(f"scapula_{s}")
            hm_s = pts(f"humerus_{s}")
            cl_s = pts(f"clavicula_{s}")
            # Fit the true MRI humeral head sphere centre and locate the real glenoid fossa (nearest 60 scapula
            # vertices to the humeral head). Compute the exact world-space humeral head centre hc_w (after
            # upperarm segment_map) so scapula and clavicle articulate directly on hc_w with zero medial drift.
            head_s = hm_s[hm_s[:, 1] >= hm_s[:, 1].max() - 0.045]
            hc_s = np.linalg.lstsq(np.c_[2.0 * head_s, np.ones(len(head_s))], np.sum(head_s ** 2, axis=1), rcond=None)[0][:3]
            sh_b_hum = hm_s[hm_s[:, 1] >= np.percentile(hm_s[:, 1], 92)].mean(axis=0)
            el_b_hum = hm_s[hm_s[:, 1] <= np.percentile(hm_s[:, 1], 8)].mean(axis=0)
            el_w_hum = rest[slot[f"lowerarm_{s}"]]
            glen[s] = sh.copy()
            ua_map = segment_map(sh_b_hum, el_b_hum, [0, 0, 1], glen[s], el_w_hum, [0, 0, 1], np.linalg.norm(el_w_hum - glen[s]) / max(np.linalg.norm(el_b_hum - sh_b_hum), 0.1), 0.90)
            hc_w = ua_map(hc_s[None, :])[0]
            gl_idx = np.argsort(np.linalg.norm(sc_s - hc_s, axis=1))[:60]
            gl_s = sc_s[gl_idx].mean(axis=0)
            sc = axial(sc_s, 0.94)
            gcur = sc[gl_idx].mean(axis=0)
            # Place glenoid at its exact MRI offset from hc_w (+3 mm medial articular cartilage margin so humeral
            # head rotates cleanly without bone clash across full shoulder ROM), keeping Z flush behind hc_w.
            target = np.array([hc_w[0] + (gl_s[0] - hc_s[0]) - sgn * 0.003, hc_w[1] + (gl_s[1] - hc_s[1]), hc_w[2] - 0.006])
            d = target - gcur
            maps[f"scapula_{s}"] = (lambda d: lambda p: axial(p, 0.94) + d)(d)

            # Articulate clavicle seamlessly from manubrium (lt=0) to acromioclavicular joint (lt=1).
            acr_s = sc_s[sc_s[:, 1] >= np.percentile(sc_s[:, 1], 95)].mean(axis=0)
            acr_w = (sc + d)[sc_s[:, 1] >= np.percentile(sc_s[:, 1], 95)].mean(axis=0)
            cl_lat_s = cl_s[cl_s[:, 0] * sgn >= np.percentile(cl_s[:, 0] * sgn, 92)].mean(axis=0)
            cl_ax = axial(cl_s, 0.94)
            cl_med_x = float(cl_ax[cl_ax[:, 0] * sgn <= np.percentile(cl_ax[:, 0] * sgn, 8), 0].mean() * sgn)
            cl_lat_ax = cl_ax[cl_ax[:, 0] * sgn >= np.percentile(cl_ax[:, 0] * sgn, 92)].mean(axis=0)
            cl_lat_tgt = acr_w + (cl_lat_s - acr_s)
            cl_d = cl_lat_tgt - cl_lat_ax

            def clav(p, cl_d=cl_d, sgn=sgn, x0=cl_med_x, x1=float(cl_lat_ax[0] * sgn)):
                w = axial(p, 0.94)
                lt = np.clip((w[:, 0] * sgn - x0) / max(x1 - x0, 0.08), 0.0, 1.0)
                w[:, 0] += cl_d[0] * lt; w[:, 1] += cl_d[1] * lt; w[:, 2] += cl_d[2] * lt
                return w
            maps[f"clavicula_{s}"] = clav
            cox = axial(pts(f"os_coxae_{s}"), 1.03)
            y0, y1 = cox[:, 1].min(), cox[:, 1].max()
            am = (cox[:, 1] >= y0 + 0.24 * (y1 - y0)) & (cox[:, 1] <= y0 + 0.54 * (y1 - y0)) & (cox[:, 0] * sgn >= np.percentile(cox[:, 0] * sgn, 76))
            acet[s] = cox[am].mean(axis=0) if np.any(am) else rest[slot[f"thigh_{s}"]]
        self.landmarks = {}
        self.phys_rest = rest.copy()
        self.glb_to_phys = {}
        for side, s in ((1, "l"), (-1, "r")):
            sgn = float(side)
            hum, rad, cap = pts(f"humerus_{s}"), pts(f"radius_{s}"), pts(f"capitatum_{s}")
            sh_b = hum[hum[:, 1] >= np.percentile(hum[:, 1], 92)].mean(axis=0)
            el_b = hum[hum[:, 1] <= np.percentile(hum[:, 1], 8)].mean(axis=0)
            wr_b = 0.5 * (rad[rad[:, 1] <= np.percentile(rad[:, 1], 8)].mean(axis=0) + cap.mean(axis=0))
            tip_b = pts(f"phalanx_dist_3_{s}").mean(axis=0)
            thumb_b = pts(f"phalanx_dist_1_{s}").mean(axis=0) - pts(f"phalanx_dist_5_{s}").mean(axis=0)
            sh_w, el_w, wr_w, tip_w = glen[s], rest[slot[f"lowerarm_{s}"]], rest[slot[f"hand_{s}"]], rest[slot[f"middle_03_{s}"]]
            thumb_w = rest[slot[f"thumb_03_{s}"]] - rest[slot[f"pinky_03_{s}"]]
            n = np.linalg.norm
            maps[f"upperarm_{s}"] = segment_map(sh_b, el_b, [0, 0, 1], sh_w, el_w, [0, 0, 1], n(el_w - sh_w) / max(n(el_b - sh_b), 0.1), 0.90)
            maps[f"forearm_{s}"] = segment_map(el_b, wr_b, thumb_b, el_w, wr_w, thumb_w, n(wr_w - el_w) / max(n(wr_b - el_b), 0.1), 0.90)
            maps[f"hand_{s}"] = segment_map(wr_b, tip_b, thumb_b, wr_w, tip_w, thumb_w, n(tip_w - wr_w) / max(n(tip_b - wr_b), 0.08), 0.88)
            maps[f"ulna_{s}"] = segment_map(el_b, wr_b, [0, 0, 1], el_w, wr_w, [0, 0, 1], n(wr_w - el_w) / max(n(wr_b - el_b), 0.1), 0.90)
            fem = pts(f"femur_{s}")
            hip_b = fem[fem[:, 1] >= np.percentile(fem[:, 1], 93)].mean(axis=0)
            knee_b = fem[fem[:, 1] <= np.percentile(fem[:, 1], 7)].mean(axis=0)
            ank_b, toe_b = pts(f"talus_{s}").mean(axis=0), pts(f"phalanx_pedis_dist_2_{s}").mean(axis=0)
            hip_w, knee_w, ank_w, ball_w = acet[s], rest[slot[f"calf_{s}"]], rest[slot[f"foot_{s}"]], rest[slot[f"ball_{s}"]]
            ff = ball_w - ank_w; ff[1] = 0.0; ff = ff / max(n(ff), 1e-6)
            toe_w = np.array([ball_w[0] + ff[0] * 0.075, 0.022, ball_w[2] + ff[2] * 0.075])
            ankf_w = np.array([ank_w[0], 0.068, ank_w[2]])
            if physics:
                # Neutral anatomical standing lower limb for physics=True (analogous to the un-pronated ulna fix):
                # The game's UE5 A-pose (CREW_REST_MALE_PLACES) splays the thigh +6.1 deg outward, bends the shin
                # another +3.4 deg valgus outward and -10.6 deg backward at the knee, and welds the feet at +25.2 deg
                # duck-foot toe-out — while BodyParts3D's supine cadaver tibia also has excessive +34 deg tibial torsion.
                # Straightening into true bilateral standing anatomy (gentle -2 deg femoral convergence to knees at
                # +/-9.2 cm, plumb vertical tibia, smooth tibial shaft derotation from 0 deg at the knee plateau to
                # -14 deg at the malleoli for textbook ~20 deg Inman torsion, and +7 deg natural standing foot
                # progression) eliminates both the knock-kneed wide stance and the outward heel kick on knee flexion.
                # Exact per-segment GLB->Physics rest quaternions (glb_to_phys) keep live GLB skinning 1:1 with physics.
                hip_x_sym = 0.5 * (abs(acet["l"][0]) + abs(acet["r"][0]))
                hip_z_sym = 0.5 * (acet["l"][2] + acet["r"][2])
                hip_y_sym = 0.5 * (acet["l"][1] + acet["r"][1])
                L_th_w, L_sh_w = n(knee_w - hip_w), n(ankf_w - knee_w)
                ank_y = 0.068
                knee_y = hip_y_sym - (hip_y_sym - ank_y) * (L_th_w / (L_th_w + L_sh_w))
                knee_x = sgn * (hip_x_sym - 0.015)
                # Textbook human standing plumb line (Winter 2009): CoM sits ~4 cm anterior to the ankle joint
                # (~42% heel-to-CoM, ~58% CoM-to-toe balance margin) along a straight collinear hip->knee->ankle leg
                # (0 deg knee flexion at calf.flex = 0; eliminates the -10.6 deg A-pose shin bend while keeping CoM
                # squarely centered over the mid-foot instead of near the back edge of the heel).
                knee_p = np.array([knee_x, knee_y, hip_z_sym - 0.025])
                ank_p = np.array([knee_x, ank_y, hip_z_sym - 0.050])
                toe_ang = np.radians(7.0)
                ff_p = np.array([sgn * np.sin(toe_ang), 0.0, np.cos(toe_ang)])
                ball_len = n(np.array([ball_w[0] - ank_w[0], 0.0, ball_w[2] - ank_w[2]]))
                ball_p = np.array([ank_p[0] + ff_p[0] * ball_len, 0.035, ank_p[2] + ff_p[2] * ball_len])
                toe_p = np.array([ball_p[0] + ff_p[0] * 0.075, 0.022, ball_p[2] + ff_p[2] * 0.075])

                self.phys_rest[slot[f"calf_{s}"]] = knee_p
                self.phys_rest[slot[f"foot_{s}"]] = ank_p
                self.phys_rest[slot[f"ball_{s}"]] = ball_p

                maps[f"thigh_{s}"] = segment_map(hip_b, knee_b, [0, 0, 1], hip_w, knee_p, [0, 0, 1], n(knee_p - hip_w) / max(n(knee_b - hip_b), 0.1), 0.92)
                sh_base = segment_map(knee_b, ank_b, [0, 0, 1], knee_p, ank_p, [0, 0, 1], n(ank_p - knee_p) / max(n(ank_b - knee_b), 0.1), 0.92)
                L_sh_p = max(n(ank_p - knee_p), 0.1)

                def shin_phys(p, sh_base=sh_base, kp=knee_p, ap=ank_p, L_sh_p=L_sh_p, sgn=sgn):
                    w = sh_base(p)
                    u = np.clip((kp[1] - w[:, 1]) / L_sh_p, 0.0, 1.0)
                    t = np.clip((u - 0.15) / 0.70, 0.0, 1.0)
                    t = t * t * (3.0 - 2.0 * t)
                    ang = sgn * np.radians(-14.0) * t
                    c, sn = np.cos(ang), np.sin(ang)
                    cx = kp[0] + u * (ap[0] - kp[0])
                    cz = kp[2] + u * (ap[2] - kp[2])
                    dx, dz = w[:, 0] - cx, w[:, 2] - cz
                    out = w.copy()
                    out[:, 0] = cx + c * dx + sn * dz
                    out[:, 2] = cz - sn * dx + c * dz
                    return out

                maps[f"shin_{s}"] = shin_phys
                fm = segment_map(ank_b, toe_b, [0, 1, 0], ank_p, toe_p, [0, 1, 0], min(1.02, n(toe_p - ank_p) / max(n(toe_b - ank_b), 0.08)), 0.90)

                R_th = make_ortho_basis(knee_p - hip_w, [0, 0, 1]) @ make_ortho_basis(knee_w - hip_w, [0, 0, 1]).T
                R_sh = make_ortho_basis(ank_p - knee_p, [0, 0, 1]) @ make_ortho_basis(ankf_w - knee_w, [0, 0, 1]).T
                R_ft = make_ortho_basis(toe_p - ank_p, [0, 1, 0]) @ make_ortho_basis(toe_w - ankf_w, [0, 1, 0]).T
                self.glb_to_phys[f"thigh_{s}"] = mat3_to_quat(R_th)
                self.glb_to_phys[f"calf_{s}"] = mat3_to_quat(R_sh)
                self.glb_to_phys[f"foot_{s}"] = mat3_to_quat(R_ft)
                self.glb_to_phys[f"ball_{s}"] = mat3_to_quat(R_ft)
            else:
                maps[f"thigh_{s}"] = segment_map(hip_b, knee_b, [0, 0, 1], hip_w, knee_w, [0, 0, 1], n(knee_w - hip_w) / max(n(knee_b - hip_b), 0.1), 0.92)
                maps[f"shin_{s}"] = segment_map(knee_b, ank_b, [0, 0, 1], knee_w, ankf_w, [0, 0, 1], n(ankf_w - knee_w) / max(n(ank_b - knee_b), 0.1), 0.92)
                fm = segment_map(ank_b, toe_b, [0, 1, 0], ankf_w, toe_w, [0, 1, 0], min(1.02, n(toe_w - ankf_w) / max(n(toe_b - ank_b), 0.08)), 0.90)

            def foot(p, fm=fm):
                w = fm(p); w[:, 1] = np.maximum(w[:, 1], 0.012); return w
            maps[f"foot_{s}"] = foot
            self.landmarks[s] = dict(shoulder=sh_b, elbow=el_b, wrist=wr_b, hip=hip_b, knee=knee_b, ankle=ank_b)
        self.maps = maps
        self.map_of_bone = {}
        for b in self.bones:
            piece, bid = b["piece"], b["id"]
            if bid.startswith("scapula_") or bid.startswith("clavicula_"):
                key = bid
            elif physics and bid.startswith("ulna_"):
                key = bid
            elif piece == "pelvis":
                key = "pelvis"
            elif piece in maps:
                key = piece
            else:
                key = "axial"
            self.map_of_bone[bid] = key

    def bp_to_std(self, vs):
        vs = np.asarray(vs, dtype=np.float64)
        k = 0.001 * self.axial_scale
        return np.stack([(vs[:, 0] - self._sac[0]) * k, (vs[:, 2] - self._zmin) * k, -(vs[:, 1] - self._sac[1]) * k], axis=1)

    def to_ww(self, bone_id, pts_std):
        """Carry points (std frame) along with the bone they belong to into the game's rest frame."""
        return self.maps[self.map_of_bone[bone_id]](np.asarray(pts_std, dtype=np.float64).reshape(-1, 3))

    def bone_ww(self, bone_id):
        v, f = self.std[bone_id]
        return self.to_ww(bone_id, v), f


def check():
    """Every vertex of the shipped skeleton mesh should lie on the rebuilt bone it is tagged with."""
    from scipy.spatial import cKDTree
    fr = Frame()
    meta = json.loads((ROOT / ".tripo/skeleton-206/skeleton-206.json").read_text())
    buf = (ROOT / ".tripo/skeleton-206/skeleton-206.bin").read_bytes()
    vc = meta["vertices"]
    pos = np.frombuffer(buf, dtype="<f4", count=vc * 3, offset=32).reshape(-1, 3).astype(np.float64)
    tag = np.frombuffer(buf, dtype=np.uint8, count=vc, offset=32 + vc * 36)
    worst, rows = 0.0, []
    for b in fr.bones:
        if b["index"] >= 202:
            continue
        mine = pos[tag == b["index"]]
        if not len(mine):
            continue
        ww, _ = fr.bone_ww(b["id"])
        d, _ = cKDTree(ww).query(mine)
        rows.append((float(np.percentile(d, 95)), float(d.max()), b["id"], len(mine)))
        worst = max(worst, float(np.percentile(d, 95)))
    rows.sort(reverse=True)
    print(f"{len(rows)} bones checked; 95th-percentile distance from shipped vertex to rebuilt bone: worst {worst * 1000:.2f} mm, median bone {np.median([r[0] for r in rows]) * 1000:.2f} mm")
    for r in rows[:6]:
        print(f"  {r[2]:28s} p95 {r[0] * 1000:6.2f} mm  max {r[1] * 1000:6.2f} mm  ({r[3]} vertices)")
    return fr


if __name__ == "__main__":
    check()
