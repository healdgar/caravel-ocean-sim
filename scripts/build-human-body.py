#!/usr/bin/env python3
"""The physics body of the game's human: one file, measured from the game's model and the scan it came from.

  segments  the rig's own joints (js/crew-skeleton.js), each carrying its real bones
  joints    centres and axes measured from the bone shapes: ball fitted to the femoral and humeral heads, hinge
            axes through the ends of humerus and femur, the ankle through the malleoli; ranges are typed in
  mass      bone volume from the bone meshes, soft tissue from the bare BodyParts3D skin around them
  contact   skin points with the real depth of tissue over bone under each one
  muscles   scripts/build-human-musculature.py lines, with strength from volume and fibre length

  python3 scripts/build-human-body.py            -> assets/crew/human-body/body-male.json
"""
from __future__ import annotations

import json
import math
import pathlib
import re
import sys
import zipfile

import numpy as np
from scipy.spatial import cKDTree

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from bodyparts3d_frame import ISA_DIR, ROOT, Frame, parse_obj  # noqa: E402

TOTAL_MASS = 76.0
BONE_DENSITY, SOFT_DENSITY = 1500.0, 1050.0
SPECIFIC_TENSION = 60.0e4  # N/m^2 (Rajagopal et al. 2016)
D = math.radians

# Optimal fibre length (cm) and pennation (deg) from cadaver architecture studies (Ward et al. 2009, lower limb;
# Holzbaur et al. 2005 and Lieber et al. 1992, upper limb). Muscles not listed get a share of their own length.
ARCH = {
    "gluteus maximus": (15.7, 22), "gluteus medius": (7.3, 21), "gluteus minimus": (6.8, 10), "psoas major": (11.7, 11), "iliacus": (10.7, 14),
    "sartorius": (40.3, 1), "rectus femoris": (7.6, 14), "vastus lateralis": (9.9, 18), "vastus medialis": (9.7, 30), "vastus intermedius": (9.9, 5),
    "gracilis": (22.8, 8), "adductor longus": (10.8, 7), "adductor brevis": (10.3, 6), "adductor magnus": (14.4, 16), "pectineus": (13.0, 0),
    "long head of biceps femoris": (9.8, 12), "short head of biceps femoris": (11.0, 12), "semitendinosus": (19.3, 13), "semimembranosus": (6.9, 15),
    "tibialis anterior": (6.8, 10), "extensor hallucis longus": (7.5, 9), "extensor digitorum longus": (6.9, 11), "fibularis longus": (5.1, 14),
    "fibularis brevis": (4.5, 11), "fibularis tertius": (5.0, 10), "medial head of gastrocnemius": (5.1, 10), "lateral head of gastrocnemius": (5.9, 12),
    "soleus": (4.4, 28), "flexor hallucis longus": (5.3, 17), "flexor digitorum longus": (4.5, 14), "tibialis posterior": (3.8, 14),
    "tensor fasciae latae": (9.5, 3), "piriformis": (2.6, 10), "popliteus": (2.9, 0), "plantaris": (4.0, 4),
    "clavicular part of deltoid": (9.8, 22), "acromial part of deltoid": (10.8, 15), "spinal part of deltoid": (13.7, 18),
    "supraspinatus": (6.8, 7), "infraspinatus muscle": (7.6, 19), "subscapularis": (8.7, 20), "teres minor": (7.4, 24), "teres major": (16.2, 16),
    "clavicular part of pectoralis major": (14.4, 17), "sternocostal part of pectoralis major": (13.9, 25), "abdominal part of pectoralis major": (13.9, 25),
    "coracobrachialis": (9.3, 27), "long head of triceps brachii": (13.4, 12), "lateral head of triceps brachii": (11.4, 9), "medial head of triceps brachii": (11.4, 9),
    "anconeus": (2.7, 0), "supinator": (3.3, 0), "long head of biceps brachii": (11.6, 0), "short head of biceps brachii": (13.2, 0), "brachialis": (8.6, 0),
    "brachioradialis": (17.3, 0), "extensor carpi radialis longus": (8.1, 0), "extensor carpi radialis brevis": (5.9, 9), "extensor carpi ulnaris": (6.2, 4),
    "flexor carpi radialis": (6.3, 3), "humeral head of flexor carpi ulnaris": (5.1, 12), "palmaris longus": (6.4, 4), "humeral head of pronator teres": (4.9, 10),
    "pronator quadratus": (2.8, 10), "flexor digitorum profundus": (7.9, 7), "extensor digitorum": (7.0, 3), "extensor digiti minimi": (6.8, 2),
    "extensor indicis": (5.9, 6), "extensor pollicis longus": (5.4, 6), "extensor pollicis brevis": (6.8, 7), "flexor pollicis longus": (5.5, 7),
    "abductor pollicis longus": (7.1, 8), "levator scapulae": (11.0, 0), "rhomboid major": (12.0, 0), "rhomboid minor": (10.0, 0), "serratus anterior": (13.0, 0),
    "pectoralis minor": (11.0, 0), "sternocleidomastoid": (10.8, 0),
    # Placed from landmarks by scripts/build-human-musculature.py (absent from the scan).
    "latissimus dorsi": (27.0, 0), "rectus abdominis": (30.0, 0), "internal oblique": (10.0, 0), "quadratus lumborum": (7.0, 0), "multifidus": (6.0, 0), "hyoid strap": (12.0, 0),
}


def sphere_fit(p):
    A = np.c_[2 * p, np.ones(len(p))]
    x, *_ = np.linalg.lstsq(A, (p ** 2).sum(axis=1), rcond=None)
    return x[:3], float(np.sqrt(max(x[3] + x[:3] @ x[:3], 0)))


def hinge_centre(v, c, ax, shaft, a0, a1):
    """Centre of curvature of a hinge's convex joint surface, measured on the bone.

    A hinge turns about the middle of the rounded end that rolls in it (the femoral condyles, the trochlea of the
    humerus, the dome of the talus), not about the gap between the two bones. v: the convex bone's vertices near the
    joint; c: a first estimate of the joint; ax: the hinge direction; shaft: from the joint toward that bone's body.
    The outline of each half of the bone (either side of its middle along the hinge) is taken over the arc a0..a1
    (radians, 0 = across the shaft, pi/2 = along it) and a circle fitted; returns the mean centre and radius.
    """
    ax = ax / np.linalg.norm(ax)
    e_up = shaft - (shaft @ ax) * ax; e_up = e_up / np.linalg.norm(e_up)
    e_f = np.cross(ax, e_up)
    r = v - c; lat = r @ ax; mid = 0.5 * (lat.min() + lat.max())
    cents, rads = [], []
    for m in (lat < mid - 0.15 * (lat.max() - mid), lat > mid + 0.15 * (lat.max() - mid)):
        if m.sum() < 30:
            continue
        U = np.c_[r[m] @ e_f, r[m] @ e_up]
        S = np.array([U[np.argmax(U @ np.array([math.cos(t), math.sin(t)]))] for t in np.linspace(a0, a1, 24)])
        A = np.c_[2 * S, np.ones(len(S))]; x = np.linalg.lstsq(A, (S ** 2).sum(1), rcond=None)[0]
        cents.append(x[:2]); rads.append(math.sqrt(x[2] + x[:2] @ x[:2]))
    cc = np.mean(cents, axis=0)
    return c + cc[0] * e_f + cc[1] * e_up, float(np.mean(rads))


def end_cap(v, a, b, frac, near_b):
    """Vertices in the last `frac` of the bone's extent along a->b (at the b end when near_b)."""
    u = (v - a) @ (b - a) / max((b - a) @ (b - a), 1e-9)
    lo, hi = np.percentile(u, 100 * frac), np.percentile(u, 100 * (1 - frac))
    return v[u >= hi] if near_b else v[u <= lo]


def hinge_axis(v, shaft):
    """Widest direction of a bone end across its shaft: the line through the two condyles."""
    shaft = shaft / np.linalg.norm(shaft)
    q = v - v.mean(axis=0)
    q = q - np.outer(q @ shaft, shaft)
    w, vec = np.linalg.eigh(np.cov(q.T))
    return vec[:, -1] / np.linalg.norm(vec[:, -1])


def rot(axis, ang):
    a = axis / np.linalg.norm(axis)
    K = np.array([[0, -a[2], a[1]], [a[2], 0, -a[0]], [-a[1], a[0], 0]])
    return np.eye(3) + math.sin(ang) * K + (1 - math.cos(ang)) * K @ K


def toward(axis, centre, probe, want):
    """Sign the axis so that a small positive turn carries `probe` in direction `want`."""
    moved = np.cross(axis, probe - centre)
    return axis if moved @ np.asarray(want, dtype=float) >= 0 else -axis


def main():
    fr = Frame(physics=True)
    spec = fr.spec
    names, parents, rest = spec["crewNames"], spec["crewParents"], np.asarray(fr.phys_rest, dtype=float)
    slot = spec["crewSlot"]
    is_seg = lambda n: n != "root" and not n.startswith("FACIAL_") and ("_twist_" not in n or n.startswith("lowerarm_twist_01_"))
    seg_names = [n for n in names if is_seg(n)]
    seg_idx = {n: i for i, n in enumerate(seg_names)}

    def seg_of_joint(j):
        while not is_seg(names[j]):
            j = parents[j]
            if j <= 0:
                return seg_idx["pelvis"]
        return seg_idx[names[j]]

    segs = []
    for n in seg_names:
        j = slot[n]
        if n.startswith("lowerarm_twist_01_"):
            par, label = seg_idx["lowerarm_" + n[-1]], "radius_" + n[-1]
        elif n.startswith("hand_"):
            par, label = seg_idx["lowerarm_twist_01_" + n[-1]], n
        else:
            par, label = (-1 if n == "pelvis" else seg_of_joint(parents[j])), n
        segs.append(dict(name=label, rig=n, parent=par, pivot=rest[j].copy(), bones=[]))
    bone_seg = {}
    for b in fr.bones:
        si = seg_of_joint(slot[b["driverName"]]) if b["driverName"] in slot else seg_idx["head"]
        bone_seg[b["id"]] = si
        if b["index"] < 202:
            segs[si]["bones"].append(b["id"])
    ww = {b["id"]: fr.bone_ww(b["id"])[0] for b in fr.bones if b["index"] < 202}
    S = lambda n: segs[[s["name"] for s in segs].index(n)]
    X, Y, Z = np.eye(3)

    # ---- joints -------------------------------------------------------------------------------------------------
    def dof(name, axis, lo, hi):
        return dict(name=name, axis=[round(float(x), 6) for x in axis / np.linalg.norm(axis)], min=round(lo, 4), max=round(hi, 4))

    # Lumped passive tissue of each joint (derived, not measured on this body): intervertebral discs as a rotational
    # spring (N m/rad for the vertebral levels the rig joint spans; Panjabi/White lumbar, thoracic and cervical
    # stiffness), and capsule-and-ligament end stops that stiffen past the joint's range.
    DISC = {"spine_01": 30.0, "spine_02": 34.0, "spine_03": 40.0, "spine_04": 55.0, "spine_05": 55.0, "neck_01": 9.0, "neck_02": 7.0, "head": 5.0}

    def passive(n):
        # Physiologically realistic passive synovial, capsule, and soft-tissue viscoelastic damping (Yoon & Mansour
        # 1982, Winters & Stark 1985, Weiss et al. 1986, Charles & Hogan 2011): zero added springs outside the
        # vertebral discs (no pose pinning), light enough that relaxed legs and arms pendulum freely under gravity
        # while suppressing unnatural zero-resistance flesh/wrist jiggle at 200 Hz.
        if n.startswith("spine_"): return dict(disc=DISC[n], stop=900.0, damping=1.30, armature=2e-3)
        if n.startswith("neck_"): return dict(disc=DISC[n], stop=900.0, damping=0.60, armature=2e-3)
        if n == "head": return dict(disc=DISC[n], stop=900.0, damping=0.45, armature=2e-3)
        if n.startswith("thigh_"): return dict(disc=0.0, stop=900.0, damping=0.80, armature=1e-3)
        if n.startswith("calf_"): return dict(disc=0.0, stop=900.0, damping=0.55, armature=1e-3)
        if n.startswith("upperarm_"): return dict(disc=0.0, stop=900.0, damping=0.50, armature=1e-3)
        if n.startswith("clavicle_"): return dict(disc=0.0, stop=500.0, damping=0.40, armature=4e-4)
        if n.startswith("lowerarm_"): return dict(disc=0.0, stop=500.0, damping=0.28, armature=4e-4)
        if n.startswith("foot_"): return dict(disc=0.0, stop=500.0, damping=0.40, armature=4e-4)
        if n.startswith("radius_"): return dict(disc=0.0, stop=500.0, damping=0.18, armature=4e-4)
        if n.startswith("hand_"): return dict(disc=0.0, stop=150.0, damping=0.22, armature=1e-4)
        if n.startswith("ball_"): return dict(disc=0.0, stop=150.0, damping=0.14, armature=1e-4)
        return dict(disc=0.0, stop=12.0, damping=0.020, armature=6e-6)

    SPINE = {  # flexion, extension, side bend, twist (rad), by the vertebrae each rig joint carries
        "spine_01": (0.35, 0.15, 0.15, 0.05), "spine_02": (0.30, 0.12, 0.15, 0.08), "spine_03": (0.15, 0.08, 0.10, 0.15),
        "spine_04": (0.10, 0.06, 0.08, 0.15), "spine_05": (0.10, 0.06, 0.08, 0.12), "neck_01": (0.30, 0.35, 0.30, 0.35),
        "neck_02": (0.30, 0.40, 0.30, 0.75), "head": (0.20, 0.25, 0.08, 0.05),
    }
    measured = {}
    VERTEBRAE = [f"vertebra_L{k}" for k in range(5, 0, -1)] + [f"vertebra_T{k}" for k in range(12, 0, -1)] + [f"vertebra_C{k}" for k in range(7, 2, -1)] + ["axis_C2", "atlas_C1"]

    def vbody(v):
        # Centre of a vertebra's body: its front two fifths (the arch and processes lie behind).
        z0, z1 = v[:, 2].min(), v[:, 2].max()
        return v[v[:, 2] >= z1 - 0.4 * (z1 - z0)].mean(axis=0)
    for s in segs:
        n, c = s["name"], s["pivot"].copy()
        side = 1.0 if n.endswith("_l") else (-1.0 if n.endswith("_r") else 0.0)
        sd = n[-1] if side else ""
        dofs = []
        if n == "pelvis":
            pass
        elif n in SPINE:
            f, e, l, t = SPINE[n]
            dofs = [dof("flex", X, -e, f), dof("bend", Z, -l, l), dof("twist", Y, -t, t)]
            # The joint sits in the disc below this segment's lowest vertebra, between the two vertebral bodies (the
            # front two fifths of each vertebra), where the spine really bends. The rig's pivots lie 2-3 cm further
            # back in the neck, in the arches: from there the muscles at the back of the neck had no leverage to hold
            # the head up and some pulled it the wrong way.
            mine = [v for v in VERTEBRAE if v in s["bones"]]
            if n == "head":
                at = ww["atlas_C1"]
                c_new = np.array([0.0, at[:, 1].max(), vbody(at)[2]])   # on the atlas, under the occipital condyles
                measured[n] = f"on top of the atlas, {np.linalg.norm(c_new - c) * 1000:.0f} mm from rig joint"
                c = c_new
            elif mine and VERTEBRAE.index(mine[0]) > 0:
                lo, below = mine[0], VERTEBRAE[VERTEBRAE.index(mine[0]) - 1]
                c_new = 0.5 * (vbody(ww[lo]) + vbody(ww[below])); c_new[0] = 0.0
                if np.linalg.norm(c_new - c) < 0.05:
                    measured[n] = f"disc between {below} and {lo}, {np.linalg.norm(c_new - c) * 1000:.0f} mm from rig joint"
                    c = c_new
        elif n.startswith("clavicle_"):
            dofs = [dof("elevate", side * Z, D(-10), D(40)), dof("protract", -side * Y, D(-20), D(30))]
        elif n.startswith("upperarm_"):
            hum = ww[f"humerus_{sd}"]
            head = end_cap(hum, rest[slot[f"upperarm_{sd}"]], rest[slot[f"lowerarm_{sd}"]], 0.10, False)
            head = head[np.linalg.norm(head - head.mean(axis=0), axis=1) < 0.035]
            cfit, r = sphere_fit(head)
            if 0.012 < r < 0.035 and np.linalg.norm(cfit - c) < 0.04:
                measured[n] = f"ball fitted to humeral head, r {r * 1000:.0f} mm, {np.linalg.norm(cfit - c) * 1000:.0f} mm from rig joint"; c = cfit
            dofs = [dof("abduct", side * Z, D(-95), D(80)), dof("forward", -side * Y, D(-45), D(130)), dof("twist", X, D(-80), D(80))]
        elif n.startswith("lowerarm_"):
            hum = ww[f"humerus_{sd}"]
            a, b = rest[slot[f"upperarm_{sd}"]], rest[slot[f"lowerarm_{sd}"]]
            cap = end_cap(hum, a, b, 0.08, True)
            ax = hinge_axis(cap, b - a)
            c0 = cap.mean(axis=0)
            ax = toward(ax, c0, rest[slot[f"hand_{sd}"]], Z)
            # The elbow turns about the middle of the trochlea and capitulum (the rounded lower end of the humerus).
            c_new, rad = hinge_centre(hum[(np.linalg.norm(hum - c0, axis=1) < 0.05) & (np.abs((hum - c0) @ ax) < 0.022)], c0, ax, a - b, math.pi, 2 * math.pi)   # between the epicondyles, which stand out past the joint surface
            moved = np.linalg.norm(c_new - c); c = c_new
            measured[n] = f"hinge through the middle of the trochlea and capitulum (r {rad * 1000:.0f} mm), {math.degrees(math.acos(min(1, abs(ax @ Y)))):.0f} deg from vertical, {moved * 1000:.0f} mm from rig joint, {np.linalg.norm(c_new - c0) * 1000:.0f} mm from the end of the bone"
            dofs = [dof("flex", ax, 0.0, D(145))]
        elif n.startswith("radius_"):
            rad, uln = ww[f"radius_{sd}"], ww[f"ulna_{sd}"]
            r_prox = rad[rad[:, 0] * side <= np.percentile(rad[:, 0] * side, 8)].mean(axis=0)
            u_dist = uln[uln[:, 0] * side >= np.percentile(uln[:, 0] * side, 92)].mean(axis=0)
            c = r_prox
            # True anatomical radioulnar pronation axis (radial head -> distal ulnar head). Zero is the game's
            # neutral mid-position (palm inward, thumb forward when arms hang at sides); full supination (anatomical
            # palm-forward) is -90 deg and full pronation (palm-down/back) is +85 deg.
            pax = toward(u_dist - r_prox, c, rest[slot[f"thumb_01_{sd}"]], -Y)
            pax = pax / np.linalg.norm(pax)
            measured[n] = f"radial head -> ulnar head pronation axis, {math.degrees(math.acos(min(1, abs(pax @ X)))):.0f} deg from X"
            dofs = [dof("pronate", pax, D(-90), D(85))]
        elif n.startswith("hand_"):
            ray = rest[slot[f"middle_01_{sd}"]] - c
            fx = toward(np.cross(ray, Y), c, c + ray, -Y)
            # Extension to 90 degrees: the wrist of a hand that bears weight flat on the ground (crawling, a push-up).
            dofs = [dof("flex", fx, D(-90), D(80)), dof("deviate", toward(Y, c, c + ray, -Z), D(-20), D(30))]
        elif re.match(r"(index|middle|ring|pinky)_metacarpal_", n):
            ray = rest[slot[n.replace("metacarpal", "01")]] - c
            lim = {"index": 2, "middle": 2, "ring": 10, "pinky": 20}[n.split("_")[0]]
            dofs = [dof("cup", toward(np.cross(ray, Y), c, c + ray, -Y), 0.0, D(lim))]
        elif re.match(r"(index|middle|ring|pinky|thumb)_0[123]_", n):
            f, k = n.split("_")[0], int(n.split("_")[1])
            nxt = f"{f}_0{k + 1}_{sd}"
            ray = (rest[slot[nxt]] - c) if nxt in slot else (c - rest[slot[f"{f}_0{k - 1}_{sd}"]])
            up = Y if f != "thumb" else np.cross(ray, side * X) / max(np.linalg.norm(np.cross(ray, side * X)), 1e-6)
            fx = toward(np.cross(ray, up), c, c + ray, -Y if f != "thumb" else -Y - Z)
            if f == "thumb":
                dofs = [dof("flex", fx, D(-15), D(50)), dof("abduct", toward(up, c, c + ray, -Y), D(-15), D(45))] if k == 1 else [dof("flex", fx, D(-10), D(60 if k == 2 else 80))]
            elif k == 1:
                dofs = [dof("flex", fx, D(-25), D(90)), dof("spread", side * up, D(-20), D(20))]
            else:
                dofs = [dof("flex", fx, 0.0, D(105 if k == 2 else 80))]
        elif n.startswith("thigh_"):
            fem = ww[f"femur_{sd}"]
            a, b = rest[slot[f"thigh_{sd}"]], rest[slot[f"calf_{sd}"]]
            head = end_cap(fem, a, b, 0.07, False)
            med = head[head[:, 0] * side <= np.percentile(head[:, 0] * side, 45)]
            cfit, r = sphere_fit(med)
            if 0.015 < r < 0.035 and np.linalg.norm(cfit - c) < 0.05:
                measured[n] = f"ball fitted to femoral head, r {r * 1000:.0f} mm, {np.linalg.norm(cfit - c) * 1000:.0f} mm from rig joint"; c = cfit
            dofs = [dof("flex", -X, D(-25), D(125)), dof("abduct", side * Z, D(-30), D(45)), dof("twist", -side * Y, D(-40), D(40))]
        elif n.startswith("calf_"):
            fem = ww[f"femur_{sd}"]
            a, b = rest[slot[f"thigh_{sd}"]], rest[slot[f"calf_{sd}"]]
            # True anatomical knee flexion-extension hinge axis (Churchill et al. 1998, Hollister et al. 1993):
            # the cylinder axis joining the posterior articular sphere centres of the medial and lateral femoral
            # condyles. Raw distal-femur point-cloud PCA picked up the anterolateral-to-posteromedial diagonal
            # (-11.5 deg inward), causing the heel to whip sideways outward whenever the knee flexed!
            fy0, fy1 = fem[:, 1].min(), fem[:, 1].max()
            cond = fem[fem[:, 1] <= fy0 + 0.09 * (fy1 - fy0)]
            c_midx = cond[:, 0].mean()
            post_c = cond[cond[:, 2] <= np.median(cond[:, 2])]
            lat_c = post_c[(post_c[:, 0] - c_midx) * side > 0.008]
            med_c = post_c[(post_c[:, 0] - c_midx) * side < -0.008]
            cl, rl = sphere_fit(lat_c)
            cm, rm = sphere_fit(med_c)
            cyl = (cl - cm) * side
            ax = toward(cyl / np.linalg.norm(cyl), 0.5 * (cl + cm), rest[slot[f"foot_{sd}"]], -Z)
            c0 = cond.mean(axis=0)
            c_new, rad = 0.5 * (cl + cm), 0.5 * (rl + rm)
            measured[n] = f"posterior femoral condyle spheres (r {rad * 1000:.0f} mm), {math.degrees(math.acos(min(1, abs(ax @ X)))):.1f} deg from X, {np.linalg.norm(c_new - c0) * 1000:.0f} mm from condyle mean"
            c = c_new
            dofs = [dof("flex", ax, 0.0, D(140))]
        elif n.startswith("foot_"):
            tib, fib, tal = ww[f"tibia_{sd}"], ww[f"fibula_{sd}"], ww[f"talus_{sd}"]
            mm, lm = tib[np.argsort(tib[:, 1])[:25]].mean(axis=0), fib[np.argsort(fib[:, 1])[:25]].mean(axis=0)
            toe = rest[slot[f"ball_{sd}"]]
            # Ankle tibiotalar hinge (Inman 1976, Rajagopal et al. 2016): horizontal transmalleolar yaw measured
            # directly from the tibia/fibula malleoli (+8 mm anterior on lateral malleolus per Inman), passing
            # through the talus trochlea centre with physiological 8.0 deg downward-lateral inclination (avoiding
            # the BodyParts3D fibula mesh's abnormally low -20 mm distal tip which created a -23 deg oblique tilt).
            f0 = toe - 0.5 * (mm + lm); f0[1] = 0; f0 /= np.linalg.norm(f0)
            pm, pl = mm - 0.005 * Y, lm - 0.003 * Y + 0.008 * f0
            h_dir = (pl - pm) * side; h_dir[1] = 0.0; h_dir /= max(np.linalg.norm(h_dir), 1e-9)
            ax1_raw = math.cos(D(8.0)) * h_dir - math.sin(D(8.0)) * side * Y
            c = 0.5 * (pm + pl)
            c[1] = float(tal.mean(axis=0)[1])
            ax1 = toward(ax1_raw, c, toe, Y)
            fwd = toe - c; fwd[1] = 0; fwd /= np.linalg.norm(fwd)
            medial = -side * X
            ax2 = math.cos(D(42)) * (math.cos(D(23)) * fwd + math.sin(D(23)) * medial) + math.sin(D(42)) * Y
            measured[n] = f"tibiotalar hinge through talus (malleolar yaw {math.degrees(math.atan2(-side * h_dir[2], h_dir[0])):.1f} deg, Inman 8 deg tilt); subtalar 42/23 deg"
            dofs = [dof("dorsiflex", ax1, D(-50), D(25)), dof("invert", toward(ax2, c, c + medial * 0.03 - Y * 0.05, Y), D(-20), D(25))]
        elif n.startswith("ball_"):
            m1, m5 = ww[f"metatarsale_1_{sd}"], ww[f"metatarsale_5_{sd}"]
            fwd = rest[slot[f"ball_{sd}"]] - rest[slot[f"foot_{sd}"]]; fwd[1] = 0; fwd /= max(np.linalg.norm(fwd), 1e-9)
            h1, h5 = m1[np.argsort(-(m1 @ fwd))[:20]].mean(axis=0), m5[np.argsort(-(m5 @ fwd))[:20]].mean(axis=0)
            c = 0.5 * (h1 + h5)
            dofs = [dof("extend", toward(h5 - h1, c, c + fwd * 0.05, Y), D(-25), D(60))]
            measured[n] = "hinge through the heads of metatarsals 1 and 5"
        # Hand joints sit in the bones themselves: each knuckle at the head of the bone before it, the wrist between
        # lunate and capitate. At this size the rig's pivots are too far off the bones for tendons to pass the right side.
        FING = {"thumb": 1, "index": 2, "middle": 3, "ring": 4, "pinky": 5}
        mh = re.match(r"(index|middle|ring|pinky|thumb)_(metacarpal|0[123])_([lr])$", n)
        if mh:
            f, part, k = mh.group(1), mh.group(2), FING[mh.group(1)]
            chain = [f"metacarpale_{k}_{sd}", f"phalanx_prox_{k}_{sd}"] + ([f"phalanx_med_{k}_{sd}"] if f != "thumb" else []) + [f"phalanx_dist_{k}_{sd}"]
            wrist = rest[slot[f"hand_{sd}"]]
            def cap(bone, far):
                v = ww[bone]; d = np.linalg.norm(v - wrist, axis=1)
                return v[d >= np.percentile(d, 85)].mean(axis=0) if far else v[d <= np.percentile(d, 15)].mean(axis=0)
            if f == "thumb":
                c_new = cap(chain[0], False) if part == "01" else cap(chain[int(part) - 2], True)
            else:
                c_new = cap(chain[0], False) if part == "metacarpal" else cap(chain[int(part) - 1], True)
            if np.linalg.norm(c_new - c) < 0.03:
                c = c_new
        elif n.startswith("hand_"):
            c_new = 0.5 * (ww[f"lunatum_{sd}"].mean(axis=0) + ww[f"capitatum_{sd}"].mean(axis=0))
            measured[n] = f"wrist between lunate and capitate, {np.linalg.norm(c_new - c) * 1000:.0f} mm from rig joint"
            c = c_new
        s["centre"], s["dofs"], s["passive"] = c, dofs, passive(n)

    # ---- mass: bones, and soft tissue under the bare skin -------------------------------------------------------
    bone_ids = [b["id"] for b in fr.bones if b["index"] < 202]
    tree = cKDTree(np.concatenate([fr.std[b][0] for b in bone_ids]))
    tag = np.concatenate([np.full(len(fr.std[b][0]), i) for i, b in enumerate(bone_ids)])
    zf = zipfile.ZipFile(ISA_DIR / "isa_BP3D_4.0_obj_99.zip")
    sv_bp, sf = parse_obj(zf.read("isa_BP3D_4.0_obj_99/FJ2810.obj"))
    sv = fr.bp_to_std(sv_bp)
    # The scan's skin is a thin sheet with an outer and an inner face; the body's surface is the outer one,
    # the triangles that face away from the bone beneath them.
    all_bone = np.concatenate([fr.std[b][0] for b in bone_ids])
    tc = sv[sf].mean(axis=1)
    _, tb = tree.query(tc)
    tn = np.cross(sv[sf[:, 1]] - sv[sf[:, 0]], sv[sf[:, 2]] - sv[sf[:, 0]])
    outer = np.einsum("ij,ij->i", tn, tc - all_bone[tb]) > 0
    sheet = abs(float(np.einsum("ij,ij->i", sv[sf[:, 0]], np.cross(sv[sf[:, 1]], sv[sf[:, 2]])).sum()) / 6)
    sf = sf[outer]
    used = np.unique(sf)
    remap = np.full(len(sv), -1); remap[used] = np.arange(len(used))
    sv, sf = sv[used], remap[sf]
    depth, nb = tree.query(sv)
    v_bone = np.array([bone_ids[i] for i in tag[nb]])
    v_seg = np.array([bone_seg[b] for b in v_bone])
    sw = np.zeros_like(sv)
    for b in np.unique(v_bone):
        m = v_bone == b
        sw[m] = fr.to_ww(b, sv[m])
    tri_seg = np.array([np.bincount(v_seg[t]).argmax() for t in sf])
    closed = abs(float(np.einsum("ij,ij->i", sv[sf[:, 0]], np.cross(sv[sf[:, 1]], sv[sf[:, 2]])).sum()) / 6)
    # Fill the body under the skin with small cubes. Each cube belongs to the segment of the bone nearest it and is
    # carried into the game's pose with that bone, so the segments tile the whole body with nothing counted twice.
    H = 0.008
    lo = sv.min(axis=0) - H
    nx, ny = int((sv[:, 0].max() - lo[0]) / H) + 2, int((sv[:, 1].max() - lo[1]) / H) + 2
    cols = {}
    A, B, C3 = sv[sf[:, 0]], sv[sf[:, 1]], sv[sf[:, 2]]
    for a3, b3, c3 in zip(A, B, C3):
        x0, x1 = int((min(a3[0], b3[0], c3[0]) - lo[0]) / H - 0.5), int((max(a3[0], b3[0], c3[0]) - lo[0]) / H + 0.5)
        y0, y1 = int((min(a3[1], b3[1], c3[1]) - lo[1]) / H - 0.5), int((max(a3[1], b3[1], c3[1]) - lo[1]) / H + 0.5)
        den = (b3[1] - c3[1]) * (a3[0] - c3[0]) + (c3[0] - b3[0]) * (a3[1] - c3[1])
        if abs(den) < 1e-14:
            continue
        for ix in range(x0, x1 + 1):
            px = lo[0] + (ix + 0.5) * H
            for iy in range(y0, y1 + 1):
                py = lo[1] + (iy + 0.5) * H
                w0 = ((b3[1] - c3[1]) * (px - c3[0]) + (c3[0] - b3[0]) * (py - c3[1])) / den
                w1 = ((c3[1] - a3[1]) * (px - c3[0]) + (a3[0] - c3[0]) * (py - c3[1])) / den
                w2 = 1 - w0 - w1
                if w0 >= 0 and w1 >= 0 and w2 >= 0:
                    cols.setdefault((ix, iy), []).append(w0 * a3[2] + w1 * b3[2] + w2 * c3[2])
    cubes = []
    for (ix, iy), zs in cols.items():
        zs.sort()
        for k in range(0, len(zs) - 1, 2):
            k0, k1 = int(math.ceil((zs[k] - lo[2]) / H - 0.5)), int(math.floor((zs[k + 1] - lo[2]) / H - 0.5))
            for iz in range(k0, k1 + 1):
                cubes.append((lo[0] + (ix + 0.5) * H, lo[1] + (iy + 0.5) * H, lo[2] + (iz + 0.5) * H))
    cubes = np.array(cubes)
    _, cnb = tree.query(cubes)
    c_bone = np.array([bone_ids[i] for i in tag[cnb]])
    c_seg = np.array([bone_seg[b] for b in c_bone])
    cw = np.zeros_like(cubes)
    for b in np.unique(c_bone):
        m = c_bone == b
        cw[m] = fr.to_ww(b, cubes[m])
    filled = len(cubes) * H ** 3
    for i, s in enumerate(segs):
        bv = 0.0
        for b in s["bones"]:
            v, f = fr.bone_ww(b)
            t = v[f]
            bv += abs(float(np.einsum("ij,ij->i", t[:, 0], np.cross(t[:, 1], t[:, 2])).sum()) / 6)
        pts = cw[c_seg == i]
        V = len(pts) * H ** 3
        if len(pts) >= 4:
            com = pts.mean(axis=0)
            q = pts - com
            C = (q.T @ q) * H ** 3 + np.eye(3) * (H ** 5 / 12) * len(pts)
        else:
            com = np.concatenate([ww[b] for b in s["bones"]]).mean(axis=0) if s["bones"] else s["pivot"]
            C = np.zeros((3, 3))
        s.update(boneVol=bv, vol=max(V, bv * 1.3), com=com, cov=C, skinTris=int((tri_seg == i).sum()))
        s["rawMass"] = bv * BONE_DENSITY + max(s["vol"] - bv, 0) * SOFT_DENSITY
    scale = TOTAL_MASS / sum(s["rawMass"] for s in segs)
    for s in segs:
        s["mass"] = s["rawMass"] * scale
        rho = s["mass"] / max(s["vol"], 1e-9)
        C = s["cov"] * rho
        I = np.trace(C) * np.eye(3) - C
        # A sliver of a segment can come out ill-conditioned; never less than a solid sphere of the same mass.
        rmin = (3 * s["vol"] / (4 * math.pi)) ** (1 / 3)
        I = 0.5 * (I + I.T)
        w, vec = np.linalg.eigh(I)
        w = np.maximum(w, 0.4 * s["mass"] * (0.5 * rmin) ** 2)
        s["inertia"] = (vec * w) @ vec.T

    # ---- contact: skin points with the tissue depth beneath them ------------------------------------------------
    vn = np.zeros_like(sw)
    fn = np.cross(sw[sf[:, 1]] - sw[sf[:, 0]], sw[sf[:, 2]] - sw[sf[:, 0]])
    for k in range(3):
        np.add.at(vn, sf[:, k], fn)
    vn /= np.maximum(np.linalg.norm(vn, axis=1, keepdims=True), 1e-12)
    area = np.zeros(len(sw)); 
    for k in range(3):
        np.add.at(area, sf[:, k], np.linalg.norm(fn, axis=1) / 6)
    n_contacts = 0
    for i, s in enumerate(segs):
        idx = np.where(v_seg == i)[0]
        # Reject skin vertices misassigned across narrow anatomical gaps in the scan pose (e.g. outer thigh skin
        # nearest to the hanging pinky phalanges, which created 9 cm ghost spheres floating 10 cm off the hands!).
        is_finger = bool(re.search(r"_0[123]_|metacarpal", s["name"]))
        is_hand_ball = bool(re.match(r"(hand|ball)_", s["name"]))
        if is_finger:
            idx = idx[depth[idx] < 0.022]
        elif is_hand_ball:
            idx = idx[depth[idx] < 0.045]
        elif s["name"].startswith("calf_"):
            # Reject outer-heel skin vertices misassigned to the low distal fibula tip (they belong to foot_*,
            # not calf_* — leaving them on calf_* made the shin scrape the floor as non-foot contact while standing).
            foot_y = segs[seg_idx["foot_" + s["name"][-1]]]["centre"][1]
            idx = idx[sw[idx, 1] >= foot_y + 0.025]
        s["contacts"] = []
        if len(idx) < 4:
            continue
        seg_area = float(area[idx].sum())
        k = int(np.clip(round(seg_area / 0.012), 3, 14)) if not is_finger else 2
        if re.match(r"(foot|ball|hand)_", s["name"]):
            k = max(k, 10 if s["name"].startswith("foot") else 6)
        chosen = [idx[np.argmin(sw[idx, 1])]]
        d = np.linalg.norm(sw[idx] - sw[chosen[0]], axis=1)
        while len(chosen) < min(k, len(idx)):
            j = idx[np.argmax(d)]; chosen.append(j)
            d = np.minimum(d, np.linalg.norm(sw[idx] - sw[j], axis=1))
        own = np.argmin(np.linalg.norm(sw[idx][:, None, :] - sw[chosen][None, :, :], axis=2), axis=1)
        r_max = 0.016 if is_finger else (0.025 if is_hand_ball else 0.045)
        for c_i, j in enumerate(chosen):
            patch = float(area[idx[own == c_i]].sum())
            dep = float(np.clip(np.median(depth[idx[own == c_i]]), 0.003, 0.06))
            r = float(np.clip(math.sqrt(patch / math.pi) * 0.6, 0.008, r_max))
            s["contacts"].append(dict(p=sw[j] - vn[j] * r, radius=r, depth=dep, area=patch, normal=vn[j]))
            n_contacts += 1

    # ---- muscles ------------------------------------------------------------------------------------------------
    mjson = json.loads((ROOT / "assets/crew/musculature/muscles.json").read_text())
    mus = mjson["muscles"]
    # Long axis of each limb segment: from its joint toward the next joint down the limb.
    seg_axis, moved_pts = {}, [0]
    name_to = {sg["name"]: i for i, sg in enumerate(segs)}
    for a_name, b_name in [("thigh", "calf"), ("calf", "foot"), ("foot", "ball"), ("upperarm", "lowerarm"), ("lowerarm", "hand"), ("radius", "hand")]:
        for sd in "lr":
            ia, ib = name_to[f"{a_name}_{sd}"], name_to[f"{b_name}_{sd}"]
            d = segs[ib]["centre"] - segs[ia]["centre"]
            seg_axis[ia] = d / np.linalg.norm(d)
    out_m, fmax_tot, n_table = [], 0.0, 0

    # ---- the quadriceps tendon at the knee ------------------------------------------------------------------------
    # The quadriceps' centrelines end at the kneecap. The pull goes on through the kneecap and the patellar ligament
    # to the tibial tuberosity, and the kneecap, bridging the two condyles, holds the tendon off the femur. All of it
    # is measured on this body's bones: the line gains a point at the tuberosity, and its kneecap point is marked as a
    # strap of the kneecap's width, which the route solver (scripts/human-route-solver.mjs) keeps as far from the
    # femur, at its middle and at both sides, as the kneecap lies in the rest posture.
    KNEE_EXT = re.compile(r"^(vastus (lateralis|medialis|intermedius)|rectus femoris)$")
    knee_geom = {}

    def knee_of(side):
        if side not in knee_geom:
            it, ic = name_to[f"thigh_{side}"], name_to[f"calf_{side}"]
            c, down_t, down_c = segs[ic]["centre"], seg_axis[it], seg_axis[ic]
            hinge = np.asarray(segs[ic]["dofs"][0]["axis"], dtype=float); hinge = hinge / np.linalg.norm(hinge)
            pat = ww[f"patella_{side}"]
            front = pat.mean(axis=0) - c; front = front - (front @ hinge) * hinge; front = front - (front @ down_t) * down_t; front = front / np.linalg.norm(front)
            half = float(np.percentile(pat @ front, 97) - np.percentile(pat @ front, 3)) / 2
            tib = ww[f"tibia_{side}"] - c
            band = tib[(tib @ down_c > 0.03) & (tib @ down_c < 0.07)]
            tub = band[band @ front >= np.percentile(band @ front, 95)].mean(axis=0) + c   # tibial tuberosity: front of the tibia, 3-7 cm below the joint
            knee_geom[side] = dict(ic=ic, it=it, down_t=down_t, down_c=down_c, hinge=hinge, c=c, tub=tub, half=half, front=front, pat=pat.mean(axis=0), tall=float(np.percentile(pat @ down_t, 97) - np.percentile(pat @ down_t, 3)) / 2, wide=0.6 * float(np.percentile(pat @ hinge, 97) - np.percentile(pat @ hinge, 3)) / 2)
            print(f"  knee_{side}: kneecap {half * 2000:.0f} mm thick; tuberosity {np.linalg.norm(tub - c) * 1000:.0f} mm from the joint centre")
        return knee_geom[side]

    # ---- where the knee's flexors meet the shank ---------------------------------------------------------------------
    # The meshes of the hamstrings, gracilis and sartorius run on down the shank as flat tendon, and their ends lay
    # 7-14 cm below the knee's axis, which gave them up to three times the leverage measured on people. Each one's
    # pull meets the shank at a bony landmark just below the joint, found here on this body's own tibia and fibula:
    # biceps femoris on the head of the fibula; semimembranosus on the back of the medial tibial condyle;
    # semitendinosus, gracilis and sartorius on the upper medial face of the tibia (the pes anserinus).
    KNEE_FLEXOR = {"long head of biceps femoris": "fibula", "short head of biceps femoris": "fibula", "semimembranosus": "condyle",
                   "semitendinosus": "pes", "gracilis": "pes", "sartorius": "pes"}
    flexor_at = {}

    def knee_flexor_end(base, side, pts):
        kind = KNEE_FLEXOR.get(base)
        if side not in ("l", "r") or not kind:
            return pts
        k = knee_of(side)
        if (side, kind) not in flexor_at:
            up = -k["down_c"]; front = k["front"]; medial = np.array([-1.0 if k["c"][0] > 0 else 1.0, 0.0, 0.0])
            tib, fib = ww[f"tibia_{side}"], ww[f"fibula_{side}"]
            top = float(np.percentile(tib @ up, 99.5))                       # the tibial plateau
            if kind == "fibula":
                h = fib @ up; at = fib[h >= np.percentile(h, 97)].mean(axis=0)   # the head of the fibula
            elif kind == "condyle":
                band = tib[(tib @ up < top - 0.008) & (tib @ up > top - 0.025)]
                d = band @ (medial - front); at = band[d >= np.percentile(d, 95)].mean(axis=0)
            else:
                band = tib[(tib @ up < top - 0.035) & (tib @ up > top - 0.06)]
                d = band @ (medial + 0.3 * front); at = band[d >= np.percentile(d, 95)].mean(axis=0)
            flexor_at[(side, kind)] = at
            print(f"  knee_{side} {kind}: flexors meet the shank {(k['c'] - at) @ up * 1000:.0f} mm below the axis, {(at - k['c']) @ front * 1000:.0f} mm in front of it")
        below = (k["ic"], name_to[f"foot_{side}"], name_to[f"ball_{side}"])
        head = [dict(q) for q in pts if q["seg"] not in below]
        if not head:
            return pts
        if base == "sartorius":
            # Sartorius passes behind the medial femoral condyle before curving forward to the pes anserinus;
            # without that bony pulley, the straight chord from mid-thigh crossed in front of the knee axis.
            ckey = (side, "post_med_condyle")
            if ckey not in flexor_at:
                up = -k["down_t"]; front = k["front"]; medial = np.array([-1.0 if k["c"][0] > 0 else 1.0, 0.0, 0.0])
                fem = ww[f"femur_{side}"]; r = fem - k["c"]
                med = fem[(r @ medial > 0.005) & (np.abs(r @ up) < 0.015)]
                d = med @ (-front)
                pt = med[d >= np.percentile(d, 95)].mean(axis=0)
                flexor_at[ckey] = pt + 0.006 * (medial - front) / math.sqrt(2.0)
                e = flexor_at[ckey] - k["c"]
                print(f"  sartorius_{side}: passes behind medial femoral condyle {-(e @ front) * 1000:.0f} mm behind the knee's axis")
            up = -k["down_t"]
            head = [q for q in head if q["seg"] != k["it"] or float((np.asarray(q["p"], dtype=float) - k["c"]) @ up) > 0.14]
            # Add a proximal adductor-canal guide 6 cm above the condyle so fascia holds sartorius posterior as it approaches the knee.
            head.append(dict(seg=int(k["it"]), bone=f"femur_{side}", p=[float(x) for x in flexor_at[ckey] + 0.06 * up + 0.008 * k["front"]], landmark=True))
            head.append(dict(seg=int(k["it"]), bone=f"femur_{side}", p=[float(x) for x in flexor_at[ckey]], landmark=True))
        bone = f"fibula_{side}" if kind == "fibula" else f"tibia_{side}"
        return head + [dict(seg=int(k["ic"]), bone=bone, p=[float(x) for x in flexor_at[(side, kind)]], landmark=True)]

    # ---- two more attachments at bony landmarks --------------------------------------------------------------------
    # The calf muscles' meshes end where their bellies do; the Achilles tendon carries their pull to the back of the
    # heel bone. Its middle is the rearmost part of the calcaneus (the first estimate, the middle of the tendon mesh's
    # foot, lay 13 mm below the ankle's axis where the back of the heel is 25 mm below it, and the calf's leverage
    # then fell as the foot pointed, where on people it rises).
    # Rectus femoris arises from the anterior inferior iliac spine, the forward point of the hip bone just above the
    # socket; its mesh's upper end met the bone on the socket's rim, 11 mm in front of the hip's centre.
    # The three heads of triceps end in one tendon on the back of the top of the olecranon; their meshes' ends met the
    # ulna 13-24 mm from the elbow's axis, nearer than the olecranon stands, and elbow extension had half its leverage.
    TRICEPS = re.compile(r"^(long|lateral|medial) head of triceps brachii$")
    ACHILLES = re.compile(r"^(soleus|lateral head of gastrocnemius|medial head of gastrocnemius|plantaris)$")
    landmark_at = {}

    def landmark_ends(base, side, pts):
        if side not in ("l", "r"):
            return pts
        if base in ("lateral head of gastrocnemius", "medial head of gastrocnemius") and pts[0]["seg"] == name_to[f"thigh_{side}"]:
            # The heads of gastrocnemius arise from the back of the femur just above each condyle and lie against the
            # back of the condyle below that; the middle of that contact is on the condyle, below the knee's axis, and
            # from there the muscle straightened the knee instead of bending it.
            k = knee_of(side); half = "lateral" if base.startswith("lateral") else "medial"; key = (side, "gastroc " + half)
            if key not in landmark_at:
                fem = ww[f"femur_{side}"]; up = -k["down_t"]; r = fem - k["c"]
                out = k["hinge"] if (ww[f"fibula_{side}"].mean(axis=0) - k["c"]) @ k["hinge"] > 0 else -k["hinge"]   # toward the outer side
                band = r[(r @ up > 0.025) & (r @ up < 0.045) & ((r @ out > 0.005) if half == "lateral" else (r @ out < -0.005))]
                d = band @ -k["front"]
                landmark_at[key] = band[d >= np.percentile(d, 92)].mean(axis=0) + k["c"]
                e = landmark_at[key] - k["c"]
                print(f"  gastrocnemius_{side} {half}: arises {e @ up * 1000:.0f} mm above and {-(e @ k['front']) * 1000:.0f} mm behind the knee's axis")
            pts = [dict(pts[0], bone=f"femur_{side}", p=[float(x) for x in landmark_at[key]], landmark=True)] + [dict(q) for q in pts[1:]]
        if ACHILLES.match(base):
            key = (side, "heel")
            if key not in landmark_at:
                cal = ww[f"calcaneus_{side}"]
                landmark_at[key] = cal[cal[:, 2] <= np.percentile(cal[:, 2], 4)].mean(axis=0)
                d = landmark_at[key] - segs[name_to[f"foot_{side}"]]["centre"]
                print(f"  heel_{side}: Achilles tendon meets the heel bone {-d[2] * 1000:.0f} mm behind and {-d[1] * 1000:.0f} mm below the ankle's axis")
            foot = (name_to[f"foot_{side}"], name_to[f"ball_{side}"])
            # The free tendon below the belly runs straight to the heel: the points that marked its course down the
            # shank are dropped, since the heel rises past them when the foot points.
            head = [dict(q) for q in pts if q["seg"] not in foot and not q["bone"].startswith("calcaneus")]
            return head + [dict(seg=int(name_to[f"foot_{side}"]), bone=f"calcaneus_{side}", p=[float(x) for x in landmark_at[key]], landmark=True)] if head else pts
        if TRICEPS.match(base):
            key = (side, "olecranon")
            if key not in landmark_at:
                ie = name_to[f"lowerarm_{side}"]; ec = segs[ie]["centre"]; along = seg_axis[ie]
                ul = ww[f"ulna_{side}"]; h = (ul - ec) @ along
                tip = ul[h <= h.min() + 0.012]                              # the top of the olecranon
                eax = np.asarray(segs[ie]["dofs"][0]["axis"], dtype=float); eax = eax / np.linalg.norm(eax)
                back = np.cross(eax, along); back = back if (tip.mean(axis=0) - ec) @ back > 0 else -back   # behind the elbow
                far = (tip - ec) @ back
                landmark_at[key] = tip[far >= np.percentile(far, 90)].mean(axis=0)   # its back edge, where the tendon ends
                # Width of the flat triceps tendon bridging the medial/lateral humeral columns over the olecranon fossa.
                hum = ww[f"humerus_{side}"]; dh = hum - ec
                col = dh[(np.abs(dh @ along) < 0.025)]
                lat = col @ eax
                landmark_at[(side, "triceps_strap")] = dict(
                    axis=[float(x) for x in eax],
                    half=round(float(0.32 * (lat.max() - lat.min())), 4),
                    tall=0.032,
                    clear=0.007,
                    fromEnd=0.024,
                    wide=True,
                )
                d = landmark_at[key] - ec; d = d - (d @ eax) * eax
                print(f"  olecranon_{side}: triceps tendon meets the ulna {np.linalg.norm(d) * 1000:.0f} mm from the elbow's axis (strap half-width {landmark_at[(side, 'triceps_strap')]['half'] * 1000:.0f} mm)")
            fore = (name_to[f"lowerarm_{side}"],)
            head = [dict(q) for q in pts if q["seg"] not in fore]
            if base == "long head of triceps brachii" and head:
                # Origin at the posterior infraglenoid tubercle of the scapula (just below and behind the glenoid),
                # dropping pinched proximal humerus points (< 7 cm from shoulder) so the tendon pulls cleanly behind
                # the glenohumeral joint across both neutral and behind-the-hip arm swing (-35..+45 deg).
                ig_key = (side, "infraglenoid")
                iu, icl = name_to[f"upperarm_{side}"], name_to[f"clavicle_{side}"]
                hc = segs[iu]["centre"]; along = seg_axis[iu]; sgn = 1.0 if side == "l" else -1.0
                if ig_key not in landmark_at:
                    sc = ww[f"scapula_{side}"]
                    # True infraglenoid tubercle: the lateral-most scapular rim directly below the glenoid fossa
                    # (~20 mm medial and ~16-22 mm inferior to humeral head centre, never 47 mm medial on the blade).
                    band = sc[(sc[:, 1] > hc[1] - 0.032) & (sc[:, 1] < hc[1] - 0.012) & (sc[:, 0] * sgn > hc[0] * sgn - 0.042)]
                    lat_band = band[band[:, 0] * sgn >= np.percentile(band[:, 0] * sgn, 70)]
                    landmark_at[ig_key] = lat_band[lat_band[:, 2] <= np.percentile(lat_band[:, 2], 40)].mean(axis=0)
                    e = landmark_at[ig_key] - hc
                    print(f"  infraglenoid_{side}: triceps long head arises {abs(e[0])*1000:.0f} mm med, {-e[1]*1000:.0f} mm below, {-e[2]*1000:.0f} mm behind shoulder")
                arm_pts = [q for q in head if q["seg"] == iu and float((np.asarray(q["p"], dtype=float) - hc) @ along) >= 0.07]
                head = [dict(seg=int(icl), bone=f"scapula_{side}", p=[float(x) for x in landmark_at[ig_key]], landmark=True)] + arm_pts
            return head + [dict(seg=int(name_to[f"lowerarm_{side}"]), bone=f"ulna_{side}", p=[float(x) for x in landmark_at[key]], landmark=True, strap=landmark_at[(side, "triceps_strap")])] if head else pts
        if base in ("long head of biceps brachii", "short head of biceps brachii", "coracobrachialis"):
            # Anatomical proximal + distal routing for all anterior shoulder flexors / biceps:
            # - Long head of biceps arises 100% from the supraglenoid tubercle, arches over the superior humeral head,
            #   and passes through the osteofibrous bicipital groove (transverse humeral ligament, tie=6 mm) to the
            #   radial tuberosity — giving positive abduction stabilization (+5..12 mm) and clean sagittal flexion
            #   rather than cutting underneath the armpit (-49 mm adduction).
            # - Short head of biceps and coracobrachialis arise from the real coracoid process tip (~31 mm medial,
            #   +32 mm anterior to humeral head) and descend along the anteromedial proximal humerus without wild
            #   axillary bowstringing.
            iu, icl = name_to[f"upperarm_{side}"], name_to[f"clavicle_{side}"]
            ie, ir = name_to[f"lowerarm_{side}"], name_to[f"radius_{side}"]
            hc = segs[iu]["centre"]; along = seg_axis[iu]; sgn = 1.0 if side == "l" else -1.0
            bic_key = (side, "biceps_coracoid")
            if bic_key not in landmark_at:
                sc, hm = ww[f"scapula_{side}"], ww[f"humerus_{side}"]
                cor_tip = sc[sc[:, 2] >= np.percentile(sc[:, 2], 97)].mean(axis=0)
                # Supraglenoid tubercle: superior lateral rim of glenoid directly under the acromion
                gl_cand = sc[(sc[:, 0] * sgn > hc[0] * sgn - 0.036) & (sc[:, 1] > hc[1] - 0.008) & (sc[:, 1] < hc[1] + 0.022)]
                sgl = gl_cand[gl_cand[:, 1] >= np.percentile(gl_cand[:, 1], 75)].mean(axis=0) if len(gl_cand) >= 5 else (hc + np.array([-0.018 * sgn, 0.012, -0.002]))
                # Bicipital (intertubercular) groove on anterior proximal humerus
                h_ax = (hm - hc) @ along
                gr_band = hm[(h_ax > 0.018) & (h_ax < 0.045)]
                gr_pt = gr_band[gr_band[:, 2] >= np.percentile(gr_band[:, 2], 88)].mean(axis=0) + np.array([0.0, 0.003, 0.004])
                landmark_at[bic_key] = dict(
                    cor=cor_tip,
                    sgl=sgl,
                    bic_arch=hc + np.array([0.004 * sgn, 0.026, 0.012]),
                    bic_groove=gr_pt,
                    conj_via=hc + np.array([0.032 * sgn, -0.002, 0.016]),
                )
                ec = cor_tip - hc
                print(f"  coracoid_{side}: {abs(ec[0])*1000:.0f} mm med, {ec[1]*1000:+.0f} mm sup, {ec[2]*1000:+.0f} mm ant")
            bm = landmark_at[bic_key]
            if base == "coracobrachialis":
                arm_pts = [dict(q) for q in pts if q["seg"] == iu and float((np.asarray(q["p"], dtype=float) - hc) @ along) >= 0.045]
                if not arm_pts:
                    arm_pts = [dict(pts[-1])]
                return [
                    dict(seg=int(icl), bone=f"scapula_{side}", p=[float(x) for x in bm["cor"]], landmark=True),
                    dict(seg=int(iu), bone=f"humerus_{side}", p=[float(x) for x in bm["conj_via"]], landmark=True, tie=0.010),
                ] + arm_pts
            key = (side, "radial tuberosity")
            if key not in landmark_at:
                ec = segs[ie]["centre"]; along_e = seg_axis[ie]
                rad, uln = ww[f"radius_{side}"], ww[f"ulna_{side}"]
                hr, hu = (rad - ec) @ along_e, (uln - ec) @ along_e
                band, other = rad[(hr > 0.03) & (hr < 0.05)], uln[(hu > 0.03) & (hu < 0.05)]
                to_ulna = other.mean(axis=0) - band.mean(axis=0); to_ulna = to_ulna - (to_ulna @ along_e) * along_e; to_ulna = to_ulna / np.linalg.norm(to_ulna)
                d = band @ to_ulna
                landmark_at[key] = band[d >= np.percentile(d, 90)].mean(axis=0)
                print(f"  radial_tuberosity_{side}: biceps tendon meets the radius {(landmark_at[key] - ec) @ along_e * 1000:.0f} mm below the elbow's axis")
            fore = (ie, ir, name_to[f"hand_{side}"])
            arm_pts = [dict(q) for q in pts if q["seg"] == iu and float((np.asarray(q["p"], dtype=float) - hc) @ along) >= 0.055]
            dist_pt = dict(seg=int(ir), bone=f"radius_{side}", p=[float(x) for x in landmark_at[key]], landmark=True)
            if base == "long head of biceps brachii":
                return [
                    dict(seg=int(icl), bone=f"scapula_{side}", p=[float(x) for x in bm["sgl"]], landmark=True, tie=0.006),
                    dict(seg=int(icl), bone=f"scapula_{side}", p=[float(x) for x in bm["bic_arch"]], landmark=True, tie=0.006),
                    dict(seg=int(iu), bone=f"humerus_{side}", p=[float(x) for x in bm["bic_groove"]], landmark=True, tie=0.006),
                ] + arm_pts + [dist_pt]
            return [
                dict(seg=int(icl), bone=f"scapula_{side}", p=[float(x) for x in bm["cor"]], landmark=True),
                dict(seg=int(iu), bone=f"humerus_{side}", p=[float(x) for x in bm["conj_via"]], landmark=True, tie=0.010),
            ] + arm_pts + [dist_pt]
        if base in ("latissimus dorsi", "teres major"):
            # Latissimus dorsi and teres major pass over the inferior angle and posterior-lateral axillary border of the
            # scapula (~3.5-4 cm behind the glenohumeral joint) before winding up to the floor/medial lip of the
            # bicipital groove (~20-26% down the humerus). Without that posterior axillary fold via-point, straight
            # chords from lower ribs/anterior scapula crossed in front of the shoulder and flipped into flexors as soon
            # as the arm swung behind the hip!
            iu, icl = name_to[f"upperarm_{side}"], name_to[f"clavicle_{side}"]
            hc = segs[iu]["centre"]; along = seg_axis[iu]; sgn = 1.0 if side == "l" else -1.0
            key_g, key_ia, key_ax = (side, "groove"), (side, "scap_inf"), (side, "scap_ax")
            if key_g not in landmark_at:
                hum = ww[f"humerus_{side}"]; h = (hum - hc) @ along; length = float(h.max() - h.min())
                band = hum[(h > 0.20 * length) & (h < 0.26 * length)]
                d = band @ (Z - Y)                                           # front of the bone, toward its under side
                landmark_at[key_g] = band[d >= np.percentile(d, 95)].mean(axis=0)
                sc = ww[f"scapula_{side}"]
                landmark_at[key_ia] = sc[sc[:, 1] <= np.percentile(sc[:, 1], 4)].mean(axis=0)
                ax_band = sc[(sc[:, 1] > hc[1] - 0.105) & (sc[:, 1] < hc[1] - 0.055) & (sc[:, 0] * sgn > hc[0] * sgn - 0.11)]
                landmark_at[key_ax] = ax_band[ax_band[:, 2] <= np.percentile(ax_band[:, 2], 10)].mean(axis=0)
                e_ax = landmark_at[key_ax] - hc
                print(f"  groove_{side}: lat/teres insert {(landmark_at[key_g] - hc) @ along * 1000:.0f} mm down humerus; posterior axillary fold {-e_ax[2]*1000:.0f} mm behind shoulder")
            if pts[-1]["seg"] != iu:
                return pts
            via_ia = dict(seg=int(icl), bone=f"scapula_{side}", p=[float(x) for x in landmark_at[key_ia]], landmark=True)
            via_ax = dict(seg=int(icl), bone=f"scapula_{side}", p=[float(x) for x in landmark_at[key_ax]], landmark=True)
            ins = dict(pts[-1], bone=f"humerus_{side}", p=[float(x) for x in landmark_at[key_g]], landmark=True)
            if base == "teres major":
                return [via_ia, via_ax, ins]
            return [dict(pts[0]), via_ia, via_ax, ins]
        if base in ("acromial part of deltoid", "clavicular part of deltoid", "spinal part of deltoid", "supraspinatus", "subscapularis"):
            # Anatomical glenohumeral routing measured from scapula, clavicle, and humerus meshes:
            # - Deltoid heads wrap over the spherical humeral-head deltoid cap (r ~ 3.2 cm: 2.3 cm head + 0.9 cm belly)
            #   to the lateral deltoid tuberosity so hanging arms retain positive abduction clearance and anterior
            #   deltoid swings the arm forward cleanly without jamming inward into the ribcage.
            # - Supraspinatus runs over the subacromial roof to the superior facet of the lateral greater tubercle
            #   (centered at z=0 so it never flips sign into an outward-twist trap).
            # - Subscapularis arises strictly from the anterior subscapular fossa (clavicle/scapula segment, never
            #   ribs) and wraps in front of the glenoid to the lesser tubercle for pure internal rotation.
            iu, icl = name_to[f"upperarm_{side}"], name_to[f"clavicle_{side}"]
            hc, cc = segs[iu]["centre"], segs[icl]["centre"]; along = seg_axis[iu]; sgn = 1.0 if side == "l" else -1.0
            sh_key = (side, "sh_landmarks")
            if sh_key not in landmark_at:
                sc, cl, hm = ww[f"scapula_{side}"], ww[f"clavicula_{side}"], ww[f"humerus_{side}"]
                h_ax = (hm - hc) @ along
                dt_band = hm[(h_ax > 0.080) & (h_ax < 0.120)]
                dtub = dt_band[dt_band[:, 1] >= np.percentile(dt_band[:, 1], 80)].mean(axis=0)
                hm_prox = hm[(h_ax > -0.015) & (h_ax < 0.038)]
                gtub_raw = hm_prox[hm_prox[:, 1] >= np.percentile(hm_prox[:, 1], 92)].mean(axis=0)
                gtub = np.array([hc[0] + sgn * max(0.014, (gtub_raw[0] - hc[0]) * sgn), gtub_raw[1] + 0.004, hc[2]])
                ltub_raw = hm_prox[hm_prox[:, 2] >= np.percentile(hm_prox[:, 2], 92)].mean(axis=0)
                ltub = np.array([hc[0] + sgn * max(0.015, (ltub_raw[0] - hc[0]) * sgn), hc[1], ltub_raw[2] + 0.004])
                acr_mask = ((sc[:, 0] - hc[0]) * sgn >= np.percentile((sc[:, 0] - hc[0]) * sgn, 80)) & (sc[:, 1] >= np.percentile(sc[:, 1], 88))
                acr_top = sc[acr_mask].mean(axis=0)
                cl_lat = cl[(cl[:, 0] - hc[0]) * sgn >= np.percentile((cl[:, 0] - hc[0]) * sgn, 65)]
                cl_ant = cl_lat[cl_lat[:, 2] >= np.percentile(cl_lat[:, 2], 70)].mean(axis=0)
                sp_band = sc[(sc[:, 1] > hc[1] - 0.005) & (sc[:, 1] < hc[1] + 0.040) & ((sc[:, 0] - hc[0]) * sgn < -0.020)]
                sc_spine = sp_band[sp_band[:, 2] <= np.percentile(sp_band[:, 2], 12)].mean(axis=0)
                sf_band = sc[(sc[:, 1] > hc[1] + 0.002) & ((sc[:, 0] - hc[0]) * sgn < -0.030)]
                sfossa = sf_band[sf_band[:, 1] >= np.percentile(sf_band[:, 1], 65)].mean(axis=0) if len(sf_band) >= 5 else (hc + np.array([-0.060 * sgn, 0.022, -0.010]))
                sb_hi = sc[(sc[:, 1] < hc[1] + 0.015) & (sc[:, 1] > hc[1] - 0.045) & ((sc[:, 0] - hc[0]) * sgn < -0.030)]
                sb_lo = sc[(sc[:, 1] <= hc[1] - 0.045) & (sc[:, 1] > hc[1] - 0.095) & ((sc[:, 0] - hc[0]) * sgn < -0.030)]
                sub_hi = sb_hi[sb_hi[:, 2] >= np.percentile(sb_hi[:, 2], 75)].mean(axis=0)
                sub_lo = sb_lo[sb_lo[:, 2] >= np.percentile(sb_lo[:, 2], 75)].mean(axis=0)
                # Rounded anatomical deltoid hood over the spherical humeral head (r ~ 2.3 cm):
                # With the scapula restored to its true MRI position (acromion roof +34 mm above hc), all three
                # deltoid heads drape smoothly over the superior-lateral humeral head with circumferential hood
                # aponeurosis tethering (tie=0.008 m) so neither anterior nor posterior heads can slip underneath
                # the humeral head into the armpit during hanging arm swing.
                landmark_at[sh_key] = dict(
                    dtub=dtub, gtub=gtub, ltub=ltub, acr_top=acr_top, cl_ant=cl_ant,
                    sc_spine=sc_spine, sfossa=sfossa, sub_hi=sub_hi, sub_lo=sub_lo,
                    cap_mid_p=hc + np.array([0.002 * sgn, 0.025, 0.000]),
                    cap_mid_d=hc + np.array([0.011 * sgn, 0.021, 0.000]),
                    cap_ant_p=hc + np.array([0.004 * sgn, 0.027, 0.020]),
                    cap_ant_d=hc + np.array([0.016 * sgn, 0.022, 0.017]),
                    cap_post_p=hc + np.array([0.004 * sgn, 0.025, -0.020]),
                    cap_post_d=hc + np.array([0.016 * sgn, 0.020, -0.017]),
                    cap_sup=hc + np.array([-0.004 * sgn, 0.030, 0.000]),
                    glenoid_ant=hc + np.array([-0.015 * sgn, -0.004, 0.026]),
                )
                print(f"  shoulder_{side}: acr ({(acr_top[0]-hc[0])*sgn*1000:+.0f},{(acr_top[1]-hc[1])*1000:+.0f})mm; dtub {(dtub - hc) @ along * 1000:.0f} mm down; gtub {(gtub[1] - hc[1]) * 1000:.0f} mm sup")
            lm = landmark_at[sh_key]
            P = lambda seg_i, bone, arr, tie=None: dict(seg=int(seg_i), bone=bone, p=[float(x) for x in arr], landmark=True, **({"tie": tie} if tie is not None else {}))
            if base == "acromial part of deltoid":
                return [P(icl, f"scapula_{side}", lm["acr_top"], 0.008), P(icl, f"scapula_{side}", lm["cap_mid_p"], 0.008), P(iu, f"humerus_{side}", lm["cap_mid_d"], 0.008), P(iu, f"humerus_{side}", lm["dtub"])]
            if base == "clavicular part of deltoid":
                return [P(icl, f"clavicula_{side}", lm["cl_ant"], 0.008), P(icl, f"clavicula_{side}", lm["cap_ant_p"], 0.008), P(iu, f"humerus_{side}", lm["cap_ant_d"], 0.008), P(iu, f"humerus_{side}", lm["dtub"] + np.array([0.0, -0.004, 0.006]))]
            if base == "spinal part of deltoid":
                return [P(icl, f"scapula_{side}", lm["sc_spine"], 0.008), P(icl, f"scapula_{side}", lm["cap_post_p"], 0.008), P(iu, f"humerus_{side}", lm["cap_post_d"], 0.008), P(iu, f"humerus_{side}", lm["dtub"] + np.array([0.0, -0.004, -0.006]))]
            if base == "supraspinatus":
                return [P(icl, f"scapula_{side}", lm["sfossa"]), P(icl, f"scapula_{side}", lm["cap_sup"], 0.008), P(iu, f"humerus_{side}", lm["gtub"], 0.008)]
            if base == "subscapularis":
                orig = lm["sub_lo"] if pts and pts[0]["p"][1] < hc[1] - 0.055 else lm["sub_hi"]
                return [P(icl, f"scapula_{side}", orig), P(icl, f"scapula_{side}", lm["glenoid_ant"], 0.008), P(iu, f"humerus_{side}", lm["ltub"])]
        if base in ("gluteus minimus", "tensor fasciae latae"):
            # Anatomical anterior hip abductor/internal-rotator routing measured on os_coxae and greater trochanter:
            # Scan centroids had collapsed gluteus minimus behind the hip axis (-21 Nm external rotation instead of
            # primary internal rotation) and pinned TFL vertically to a false pelvis:femur waypoint.
            it, ip = name_to[f"thigh_{side}"], name_to["pelvis"]
            hc = segs[it]["centre"]; sgn = 1.0 if side == "l" else -1.0
            gl_key = (side, "glut_landmarks")
            if gl_key not in landmark_at:
                hip, fem = ww[f"os_coxae_{side}"], ww[f"femur_{side}"]
                gt = fem[((fem[:, 0] - hc[0]) * sgn > 0.030) & (fem[:, 1] > hc[1] - 0.045) & (fem[:, 1] < hc[1] + 0.040)]
                gt_ant = gt[gt[:, 2] >= np.percentile(gt[:, 2], 88)].mean(axis=0)
                gt_lat = gt[(gt[:, 0] - hc[0]) * sgn >= np.percentile((gt[:, 0] - hc[0]) * sgn, 90)].mean(axis=0)
                gt_post = gt[gt[:, 2] <= np.percentile(gt[:, 2], 12)].mean(axis=0)
                il = hip[(hip[:, 1] > hc[1] + 0.040) & ((hip[:, 0] - hc[0]) * sgn > -0.025)]
                il_ant = il[(il[:, 2] >= np.percentile(il[:, 2], 80)) & (il[:, 1] > hc[1] + 0.060)].mean(axis=0)
                il_mid = il[(np.abs(il[:, 2] - hc[2]) < 0.025) & (il[:, 1] > hc[1] + 0.075)].mean(axis=0)
                il_post = il[(il[:, 2] <= np.percentile(il[:, 2], 18)) & (il[:, 1] > hc[1] + 0.055)].mean(axis=0)
                il_min = il[(il[:, 2] >= np.percentile(il[:, 2], 70)) & (il[:, 1] > hc[1] + 0.035) & (il[:, 1] < hc[1] + 0.085)].mean(axis=0)
                il_tfl = hip[(hip[:, 1] > hc[1] + 0.055) & ((hip[:, 0] - hc[0]) * sgn > 0.005)]
                asis = il_tfl[il_tfl[:, 2] >= np.percentile(il_tfl[:, 2], 85)].mean(axis=0)
                landmark_at[gl_key] = dict(gt_ant=gt_ant, gt_lat=gt_lat, gt_post=gt_post, il_ant=il_ant, il_mid=il_mid, il_post=il_post, il_min=il_min, asis=asis)
                print(f"  glute_{side}: ant ilium +{(il_ant[2] - hc[2]) * 1000:.0f} mm ant -> gt_ant ({(gt_ant[0] - hc[0]) * sgn * 1000:.0f} lat, {(gt_ant[2] - hc[2]) * 1000:.0f} ant)")
            gl = landmark_at[gl_key]
            P = lambda seg_i, bone, arr: dict(seg=int(seg_i), bone=bone, p=[float(x) for x in arr], landmark=True)
            if base == "gluteus minimus":
                return [P(ip, f"os_coxae_{side}", gl["il_min"]), P(it, f"femur_{side}", 0.30 * gl["gt_ant"] + 0.70 * gl["gt_lat"])]
            if base == "tensor fasciae latae":
                dist = [dict(q) for q in pts if q["seg"] == it and q["p"][1] < hc[1] - 0.025]
                return [P(ip, f"os_coxae_{side}", gl["asis"]), P(it, f"femur_{side}", gl["gt_lat"])] + dist[:1]
        if base in ("semimembranosus", "semitendinosus", "gracilis", "long head of biceps femoris"):
            # Biarticular pelvis->tibia muscles have zero anatomical attachment along the proximal/mid femur shaft.
            # Scan belly centroids bolted to thigh_{side} 6 cm below the ischial tuberosity created an artificial
            # -65 Nm external-rotation lever arm and robbed hip-extension leverage; keep only pelvis origin,
            # distal posterior condyle wrap near the knee (preserving knee-flexion moment arm), and calf insertion.
            ip, it, ic = name_to["pelvis"], name_to[f"thigh_{side}"], name_to[f"calf_{side}"]
            p_pts = [dict(q) for q in pts if q["seg"] == ip]
            t_pts = [dict(q) for q in pts if q["seg"] == it]
            c_pts = [dict(q) for q in pts if q["seg"] == ic]
            if p_pts and c_pts:
                return ([p_pts[0], t_pts[-1], c_pts[-1]] if t_pts else [p_pts[0], c_pts[-1]])
        if base in ("adductor magnus", "adductor longus", "adductor brevis", "adductor minimus"):
            # Hip adductors span from pubis/ischium to the linea aspera on the femur shaft. Proximal groin-flesh
            # centroids bolted rigidly to thigh_{side} 6.5 cm medial to the hip created a fake -174 Nm external
            # rotation torque and -5.2 Nm passive outward-splaying pull during hip extension (push-off).
            ip, it = name_to["pelvis"], name_to[f"thigh_{side}"]
            p_pts = [dict(q) for q in pts if q["seg"] == ip]
            t_pts = [dict(q) for q in pts if q["seg"] == it]
            if p_pts and t_pts:
                return [p_pts[0], t_pts[-1]]
        if base == "descending part of trapezius":
            # Upper trapezius inserts along the lateral third of the clavicle (~8 cm lateral to the sternoclavicular
            # joint), not 3.4 cm medial where the thin scan mesh terminated.
            icl = name_to[f"clavicle_{side}"]; sgn = 1.0 if side == "l" else -1.0
            key_c = (side, "lat_clav")
            if key_c not in landmark_at:
                clv = ww[f"clavicula_{side}"]
                x_s = clv[:, 0] * sgn
                band = clv[(x_s >= np.percentile(x_s, 72)) & (x_s <= np.percentile(x_s, 92))]
                landmark_at[key_c] = band[band[:, 1] >= np.percentile(band[:, 1], 70)].mean(axis=0)
                d = landmark_at[key_c] - segs[icl]["centre"]
                print(f"  upper_trap_{side}: inserts {abs(d[0])*1000:.0f} mm lateral to clavicle joint")
            if pts and pts[0]["seg"] == icl:
                isp5 = name_to["spine_05"]
                upper = [dict(q) for q in pts[1:] if q["seg"] != isp5]
                if upper:
                    return [dict(pts[0], bone=f"clavicula_{side}", p=[float(x) for x in landmark_at[key_c]], landmark=True)] + upper
                return [dict(pts[0], bone=f"clavicula_{side}", p=[float(x) for x in landmark_at[key_c]], landmark=True)] + [dict(q) for q in pts[1:]]
            return pts
        if base == "rectus femoris":
            key = (side, "aiis")
            hc = segs[name_to[f"thigh_{side}"]]["centre"]
            if key not in landmark_at:
                hip = ww[f"os_coxae_{side}"]
                band = hip[(hip[:, 1] > hc[1] + 0.02) & (hip[:, 1] < hc[1] + 0.052) & (np.abs(hip[:, 0] - hc[0]) < 0.03)]
                landmark_at[key] = band[band[:, 2] >= np.percentile(band[:, 2], 97)].mean(axis=0) + np.array([0.0, 0.0, 0.005])
                d = landmark_at[key] - hc
                print(f"  aiis_{side}: rectus femoris arises {d[2] * 1000:.0f} mm in front of and {d[1] * 1000:.0f} mm above the hip's centre")
            # Drop pinched proximal thigh points within 7 cm below the hip where the scan mesh tucked into the crease.
            it = name_to[f"thigh_{side}"]
            rest = [dict(q) for q in pts[1:] if not (q["seg"] == it and q["p"][1] > hc[1] - 0.07)]
            return [dict(pts[0], p=[float(x) for x in landmark_at[key]], landmark=True)] + rest
        if base == "psoas major":
            # Every hip-crossing fascicle of psoas major passes over the iliopectineal eminence (the anterior pelvic
            # brim medial to the hip joint). Without this pulley, medial fascicles cut straight through the acetabulum.
            it, ip = name_to[f"thigh_{side}"], name_to["pelvis"]
            if any(q["seg"] == it for q in pts) and any(q["seg"] != it for q in pts):
                key = (side, "iliopectineal")
                hc = segs[it]["centre"]
                if key not in landmark_at:
                    hip = ww[f"os_coxae_{side}"]; sgn = 1.0 if side == "l" else -1.0
                    dx = (hip[:, 0] - hc[0]) * sgn
                    brim = hip[(dx > -0.055) & (dx < -0.020) & (hip[:, 1] > hc[1] - 0.025) & (hip[:, 1] < hc[1] + 0.025)]
                    landmark_at[key] = brim[brim[:, 2] >= np.percentile(brim[:, 2], 95)].mean(axis=0) + np.array([0.0, 0.0, 0.005])
                    d = landmark_at[key] - hc
                    print(f"  iliopectineal_{side}: psoas major crosses {d[2] * 1000:.0f} mm in front of and {abs(d[0]) * 1000:.0f} mm medial to the hip's centre")
                via = dict(seg=int(ip), bone=f"os_coxae_{side}", p=[float(x) for x in landmark_at[key]], landmark=True)
                thigh_pts = [dict(q) for q in pts if q["seg"] == it]
                upper_pts = [dict(q) for q in pts if q["seg"] != it and not (q["seg"] == ip and q["p"][1] < hc[1] + 0.045)]
                return (thigh_pts + [via] + upper_pts) if pts[0]["seg"] == it else (upper_pts + [via] + thigh_pts)
        if base == "pronator quadratus":
            # Scan slice centroids collapsed to an 8 mm cluster; place on the actual anterior (volar, -Y in T-pose)
            # distal fifth of the ulna and radius (~2.8 cm span, matching cadaver optimal fibre length).
            key_u, key_r = (side, "pq_ulna"), (side, "pq_radius")
            if key_u not in landmark_at:
                sgn = 1.0 if side == "l" else -1.0
                uln, rad = ww[f"ulna_{side}"], ww[f"radius_{side}"]
                u_x0, u_x1 = float(np.percentile(uln[:, 0] * sgn, 76)), float(np.percentile(uln[:, 0] * sgn, 90))
                ub = uln[(uln[:, 0] * sgn >= u_x0) & (uln[:, 0] * sgn <= u_x1)]
                rb = rad[(rad[:, 0] * sgn >= u_x0) & (rad[:, 0] * sgn <= u_x1)]
                landmark_at[key_u] = ub[ub[:, 1] <= np.percentile(ub[:, 1], 15)].mean(axis=0)
                landmark_at[key_r] = rb[rb[:, 1] <= np.percentile(rb[:, 1], 15)].mean(axis=0)
                print(f"  pronator_quadratus_{side}: ulna->radius span {np.linalg.norm(landmark_at[key_r] - landmark_at[key_u]) * 1000:.1f} mm")
            return [
                dict(seg=int(name_to[f"lowerarm_{side}"]), bone=f"ulna_{side}", p=[float(x) for x in landmark_at[key_u]], landmark=True),
                dict(seg=int(name_to[f"radius_{side}"]), bone=f"radius_{side}", p=[float(x) for x in landmark_at[key_r]], landmark=True),
            ]
        if base == "rectus capitis posterior minor":
            # The scan's two attachment endpoints collapsed onto the same occipital point, inverting this extensor's sign.
            key_c1, key_oc = (side, "rcpm_c1"), (side, "rcpm_occ")
            if key_c1 not in landmark_at:
                sgn = 1.0 if side == "l" else -1.0
                c1 = ww["atlas_C1"]
                c1_side = c1[c1[:, 0] * sgn >= -0.005]
                landmark_at[key_c1] = c1_side[c1_side[:, 2] <= np.percentile(c1_side[:, 2], 5)].mean(axis=0)
                hc_head = segs[name_to["head"]]["centre"]
                occ = ww["os_occipitale"]
                band = occ[(occ[:, 1] > hc_head[1] + 0.005) & (occ[:, 1] < hc_head[1] + 0.025) & (occ[:, 2] < hc_head[2] - 0.025) & (occ[:, 0] * sgn > 0.004) & (occ[:, 0] * sgn < 0.025)]
                landmark_at[key_oc] = band[band[:, 2] <= np.percentile(band[:, 2], 15)].mean(axis=0)
            return [
                dict(seg=int(name_to["neck_02"]), bone="atlas_C1", p=[float(x) for x in landmark_at[key_c1]], landmark=True),
                dict(seg=int(name_to["head"]), bone="os_occipitale", p=[float(x) for x in landmark_at[key_oc]], landmark=True),
            ]
        return pts

    def knee_wrap(base, side, pts):
        if side not in ("l", "r") or not KNEE_EXT.match(base):
            return pts, None
        k = knee_of(side)
        # All four heads pull through the kneecap, which sits in the groove of the femur, and their tendon runs on
        # over its front face into the patellar ligament. Whatever bone the end of a head's own mesh was nearest
        # (kneecap, femur or tibia), its line runs down the thigh to above the kneecap, then to the middle of the
        # kneecap's front face, then to the tuberosity.
        below = (k["ic"], name_to[f"foot_{side}"], name_to[f"ball_{side}"])
        head = [dict(q) for q in pts if q["seg"] not in below and (q["seg"] != k["it"] or float((np.asarray(q["p"], dtype=float) - k["pat"]) @ -k["down_t"]) > k["tall"] + 0.01)]
        if not head:
            return pts, None
        head.append(dict(seg=int(k["ic"]), bone=f"patella_{side}", p=[float(x) for x in k["pat"] + k["half"] * k["front"]],
                         strap=dict(axis=[float(x) for x in k["hinge"]], half=round(k["wide"], 4), tall=round(k["tall"], 4))))
        head.append(dict(seg=int(k["ic"]), bone=f"tibia_{side}", p=[float(x) for x in k["tub"]]))
        return head, None
    moved_down, line_recs, reach_cache = [0], [], {}

    def bone_reach(si, child):
        # How far segment si's own bones extend past the child's joint centre, along the child's long axis.
        if (si, child) not in reach_cache:
            vs = [ww[b] for b, sg in bone_seg.items() if sg == si and b in ww]
            reach_cache[(si, child)] = max((float(((v - segs[child]["centre"]) @ seg_axis[child]).max()) for v in vs), default=0.0)
        return reach_cache[(si, child)]
    for m in mus:
        base = re.sub(r"\b(left|right) ", "", m["name"])
        if base == "gluteus medius" and m["side"] in ("l", "r") and len(m["lines"]) == 1:
            # Split the broad fan-shaped gluteus medius into its three anatomical compartments (anterior 38%,
            # middle 34%, posterior 28%; Rajagopal et al. 2016) sharing the same muscle group (NG unchanged).
            # The single scan centroid had fallen entirely behind the hip (-49 Nm external rotation), creating a
            # 12:1 outward-twisting imbalance that splayed both feet +48 deg outward while walking.
            sd = m["side"]; it, ip = name_to[f"thigh_{sd}"], name_to["pelvis"]
            hc = segs[it]["centre"]; sgn = 1.0 if sd == "l" else -1.0
            gl_key = (sd, "glut_landmarks")
            if gl_key not in landmark_at:
                hip, fem = ww[f"os_coxae_{sd}"], ww[f"femur_{sd}"]
                gt = fem[((fem[:, 0] - hc[0]) * sgn > 0.030) & (fem[:, 1] > hc[1] - 0.045) & (fem[:, 1] < hc[1] + 0.040)]
                gt_ant = gt[gt[:, 2] >= np.percentile(gt[:, 2], 88)].mean(axis=0)
                gt_lat = gt[(gt[:, 0] - hc[0]) * sgn >= np.percentile((gt[:, 0] - hc[0]) * sgn, 90)].mean(axis=0)
                gt_post = gt[gt[:, 2] <= np.percentile(gt[:, 2], 12)].mean(axis=0)
                il = hip[(hip[:, 1] > hc[1] + 0.040) & ((hip[:, 0] - hc[0]) * sgn > -0.025)]
                il_ant = il[(il[:, 2] >= np.percentile(il[:, 2], 80)) & (il[:, 1] > hc[1] + 0.060)].mean(axis=0)
                il_mid = il[(np.abs(il[:, 2] - hc[2]) < 0.025) & (il[:, 1] > hc[1] + 0.075)].mean(axis=0)
                il_post = il[(il[:, 2] <= np.percentile(il[:, 2], 18)) & (il[:, 1] > hc[1] + 0.055)].mean(axis=0)
                il_min = il[(il[:, 2] >= np.percentile(il[:, 2], 70)) & (il[:, 1] > hc[1] + 0.035) & (il[:, 1] < hc[1] + 0.085)].mean(axis=0)
                il_tfl = hip[(hip[:, 1] > hc[1] + 0.055) & ((hip[:, 0] - hc[0]) * sgn > 0.005)]
                asis = il_tfl[il_tfl[:, 2] >= np.percentile(il_tfl[:, 2], 85)].mean(axis=0)
                landmark_at[gl_key] = dict(gt_ant=gt_ant, gt_lat=gt_lat, gt_post=gt_post, il_ant=il_ant, il_mid=il_mid, il_post=il_post, il_min=il_min, asis=asis)
                print(f"  glute_{sd}: ant ilium +{(il_ant[2] - hc[2]) * 1000:.0f} mm ant -> gt_ant ({(gt_ant[0] - hc[0]) * sgn * 1000:.0f} lat, {(gt_ant[2] - hc[2]) * 1000:.0f} ant)")
            gl = landmark_at[gl_key]
            lf_m, pen_m = ARCH[base][0] / 100 * (fr.axial_scale), D(ARCH[base][1])
            for share_f, orig_p, ins_p in [(0.38, gl["il_ant"], 0.30 * gl["gt_ant"] + 0.70 * gl["gt_lat"]), (0.34, gl["il_mid"], gl["gt_lat"]), (0.28, gl["il_post"], gl["gt_post"])]:
                L_f = float(np.linalg.norm(ins_p - orig_p))
                lf_c = float(np.clip(lf_m, 0.008, 0.92 * L_f))
                fmax_f = SPECIFIC_TENSION * (m["volumeM3"] * share_f) * math.cos(pen_m) / lf_c
                n_table += 1; fmax_tot += fmax_f
                pts_f = [
                    dict(seg=int(ip), bone=f"os_coxae_{sd}", p=[float(x) for x in orig_p], landmark=True),
                    dict(seg=int(it), bone=f"femur_{sd}", p=[float(x) for x in ins_p], landmark=True),
                ]
                line_recs.append((m["name"], len(out_m)))
                out_m.append(dict(name=m["name"], side=sd, fmax=round(fmax_f, 1), fibre=round(lf_c, 4), pennation=round(pen_m, 4),
                                  tendon=round(max(L_f - lf_c * math.cos(pen_m), 0.0), 4), anatLength=round(L_f, 4), source="table", points=pts_f))
            continue
        for ln in m["lines"]:
            ps = np.array([p["s"] for p in ln["points"]])
            L_anat = float(np.linalg.norm(np.diff(ps, axis=0), axis=1).sum())
            if base in ARCH:
                lf, pen = ARCH[base][0] / 100 * (fr.axial_scale), D(ARCH[base][1]); src = "table"
            else:
                lf, pen, src = 0.45 * L_anat, D(5), "share of length"
            lf = float(np.clip(lf, 0.008, 0.92 * L_anat))
            vol = m["volumeM3"] * ln["share"]
            fmax = SPECIFIC_TENSION * vol * math.cos(pen) / lf
            n_table += src == "table"
            fmax_tot += fmax
            pts = [dict(seg=int(bone_seg[p["bone"]]), bone=p["bone"], p=p["p"]) for p in ln["points"]]
            # A point of the path that lies beside a bone but has not yet passed that bone's joint (the part of
            # gluteus maximus over the hip, a hamstring above the knee) rides the segment before the joint: the
            # muscle slides over the bone end there, it is not fixed to it.
            for p in pts[1:-1]:
                while True:
                    sg = segs[p["seg"]]
                    if sg["parent"] < 0 or p["seg"] not in seg_axis:
                        break
                    if float((np.asarray(p["p"]) - sg["centre"]) @ seg_axis[p["seg"]]) >= 0.012:
                        break
                    p["seg"] = sg["parent"]; moved_pts[0] += 1
            # The converse: a point carried by a bone but lying beyond that bone's far end along the next limb
            # segment of the path (a hamstring's belly below the ischium) rides that next segment: nothing of the
            # first bone is there to hold it, and pinned to it the muscle gets a false, long lever at the joint.
            for k in range(1, len(pts) - 1):
                p = pts[k]
                while True:
                    later = next((q["seg"] for q in pts[k + 1:] if q["seg"] != p["seg"]), None)
                    child = later
                    while child is not None and child >= 0 and segs[child]["parent"] != p["seg"]:
                        child = segs[child]["parent"]
                    if child is None or child < 0 or child not in seg_axis:
                        break
                    if float((np.asarray(p["p"]) - segs[child]["centre"]) @ seg_axis[child]) <= bone_reach(p["seg"], child) + 0.01:
                        break
                    p["seg"] = child; moved_down[0] += 1
            pts, wrap = knee_wrap(base, m["side"], pts)
            pts = knee_flexor_end(base, m["side"], pts)
            pts = landmark_ends(base, m["side"], pts)
            # Enforce segment-tree path monotonicity: a muscle slides smoothly from origin segment to insertion
            # segment along the unique tree path between them without ping-ponging across intermediate joints
            # (e.g. flexor carpi radialis jumping lowerarm -> radius -> lowerarm -> radius and creating a 34 mm
            # phantom supination windlass, or sternocleidomastoid jumping head -> neck_02 -> head).
            if len(pts) >= 3 and pts[0]["seg"] != pts[-1]["seg"]:
                def anc_list(si):
                    out_a = []
                    while si >= 0:
                        out_a.append(si); si = segs[si]["parent"]
                    return out_a
                a0, a1 = anc_list(pts[0]["seg"]), anc_list(pts[-1]["seg"])
                s1_set = set(a1)
                lca = next(x for x in a0 if x in s1_set)
                tree_path = a0[:a0.index(lca) + 1] + list(reversed(a1[:a1.index(lca)]))
                path_pos = {sg_i: idx for idx, sg_i in enumerate(tree_path)}
                def project_seg(sg_i):
                    while sg_i >= 0 and sg_i not in path_pos:
                        sg_i = segs[sg_i]["parent"]
                    return path_pos.get(sg_i, 0)
                hi_pos = 0
                for k_pt in range(1, len(pts) - 1):
                    pi = project_seg(pts[k_pt]["seg"])
                    if pi < hi_pos:
                        pi = hi_pos
                    else:
                        hi_pos = pi
                    pts[k_pt]["seg"] = int(tree_path[pi])
            if len({p["seg"] for p in pts}) < 2:
                continue  # both ends on one rigid segment: it cannot move anything in this body
            line_recs.append((m["name"], len(out_m)))
            out_m.append(dict(name=m["name"], side=m["side"], fmax=round(fmax, 1), fibre=round(lf, 4), pennation=round(pen, 4),
                              tendon=round(max(L_anat - lf * math.cos(pen), 0.0), 4), anatLength=round(L_anat, 4), source=src, points=pts, **({"wrap": wrap} if wrap else {})))

    # A slip that ends on a bone the same muscle's other slip passes on its way further down the limb (a hamstring
    # mesh touching the femoral condyle on its way to the tibia) is not an insertion: the muscle only lies against
    # that bone. Its strength goes to the slips that reach the far bone.
    def is_ancestor(a_seg, d_seg):
        d_seg = segs[d_seg]["parent"]
        while d_seg >= 0:
            if d_seg == a_seg:
                return True
            d_seg = segs[d_seg]["parent"]
        return False
    by_name, drop = {}, set()
    for name, idx in line_recs:
        by_name.setdefault(name, []).append(idx)
    for name, idxs in by_name.items():
        ends = {i: out_m[i]["points"][-1]["seg"] for i in idxs}
        starts = {i: out_m[i]["points"][0]["seg"] for i in idxs}
        far = [i for i in idxs if not any(is_ancestor(ends[i], ends[k]) and starts[k] == starts[i] for k in idxs)]
        # Only on the long limb bones: tendons to the fingers and toes do insert on each bone they pass.
        short = [i for i in idxs if i not in far and re.match(r"(thigh|calf|upperarm|lowerarm|radius)_", segs[ends[i]]["name"])]
        far = [i for i in idxs if i not in short]
        if short and far:
            lost = sum(out_m[i]["fmax"] for i in short)
            kept = sum(out_m[i]["fmax"] for i in far)
            for i in far:
                out_m[i]["fmax"] = round(out_m[i]["fmax"] * (1 + lost / kept), 1)
            drop.update(short)
            print(f"  {name}: {len(short)} slip(s) ending on a bone it only passes dropped, {lost:.0f} N given to the {len(far)} that reach the far bone")
    out_m = [m_ for i, m_ in enumerate(out_m) if i not in drop]

    # Peak forces from published measurements where there are any (scripts/human_muscle_strength.py): the mesh
    # volumes place muscles well but size them badly. A muscle's lines keep the shares the mesh gave them.
    from human_muscle_strength import strength_table
    sized, used = {}, set()
    for names, (force, tag) in strength_table().items():
        for side in ("left", "right"):
            idx = [i for i, m_ in enumerate(out_m) if not m_.get("ligament") and m_["side"] == side[0] and re.sub(r"\b(left|right) ", "", m_["name"]) in names]
            if not idx:
                continue
            was = sum(out_m[i]["fmax"] for i in idx)
            for i in idx:
                out_m[i]["fmax"] = round(out_m[i]["fmax"] * force / was, 1)
                out_m[i]["strength"] = tag
            used.add(names)
            if side == "left":
                sized[" + ".join(names)] = (was, force, tag)
    missing = [" + ".join(n) for n in strength_table() if n not in used]
    print(f"  peak force from published tables for {len(sized)} muscles a side (mesh-volume force -> table force):")
    for n, (was, force, tag) in sorted(sized.items(), key=lambda kv: kv[1][1] / max(kv[1][0], 1)):
        if force / max(was, 1) > 1.8 or force / max(was, 1) < 0.55:
            print(f"    {n}: {was:.0f} -> {force:.0f} N ({tag})")
    if missing:
        print(f"  in the tables but not in the body: {', '.join(missing)}")
    print(f"  {moved_down[0]} path points beyond their bone's end moved to the next segment")

    # Ligaments: passive bands between bones, no fibres to excite. Their slack length is set by the solver at the
    # neutral posture; `fmax` is the tension at 6% stretch.
    for lg in mjson.get("ligaments", []):
        out_m.append(dict(name=lg["name"], side=lg["side"], ligament=True, fmax=lg["fmax"], fibre=0.0, pennation=0.0, tendon=0.0, anatLength=0.0, source="landmarks",
                          points=[dict(seg=int(bone_seg[p["bone"]]), bone=p["bone"], p=p["p"]) for p in lg["points"]]))
    R = lambda a: [round(float(x), 6) for x in np.asarray(a).ravel()]
    body = dict(
        sources=dict(rig="js/crew-skeleton.js CREW_REST_MALE_PLACES", bones="BodyParts3D 4.0 via scripts/build-human-skeleton-206.py", soft="BodyParts3D 4.0 skin FJ2810 and muscle meshes (CC BY-SA 2.1 JP)"),
        totalMass=TOTAL_MASS,
        segments=[dict(name=s["name"], rig=s["rig"], parent=s["parent"], centre=R(s["centre"]), dofs=s["dofs"], passive=s["passive"], bones=s["bones"], mass=round(s["mass"], 5), com=R(s["com"]), inertia=R(s["inertia"]),
                       **({"glbToPhys": R(fr.glb_to_phys[s["name"]])} if s["name"] in fr.glb_to_phys else {}),
                       contacts=[dict(p=R(c["p"]), radius=round(c["radius"], 4), depth=round(c["depth"], 4), area=round(c["area"], 5), normal=R(c["normal"])) for c in s["contacts"]]) for s in segs],
        muscles=out_m,
    )
    out = ROOT / "assets/crew/human-body/body-male.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(body))
    # Always fit volumetric flesh+muscle self-collision capsules immediately after rebuilding body-male.json so
    # arm-torso / leg-leg collision volumes can never be silently dropped on a body rebuild.
    import subprocess
    subprocess.run([sys.executable, str(ROOT / "scripts/build-human-volumes.py")], check=True)

    ndof = sum(len(s["dofs"]) for s in segs)
    print(f"{len(segs)} segments, {ndof} joint degrees of freedom (+6 for the pelvis), {n_contacts} skin contact points, {len(out_m)} muscle lines ({n_table} with table fibre lengths)")
    print(f"skin: outer face {len(sv)} vertices (sheet itself {sheet * 1000:.1f} L), enclosing {closed * 1000:.1f} L, filled with {len(cubes)} cubes = {filled * 1000:.1f} L; segment volumes sum {sum(s['vol'] for s in segs) * 1000:.1f} L; bones {sum(s['boneVol'] for s in segs) * 1000:.2f} L; density scale to {TOTAL_MASS} kg: {scale:.3f}")
    grp = lambda pat: [s for s in segs if re.match(pat, s["name"])]
    for label, pat, ref in [("pelvis", r"pelvis$", 11.2), ("spine (5)", r"spine_", 32.3), ("neck + head", r"(neck|head)", 6.9), ("shoulder girdle (each)", r"clavicle_l", None), ("upper arm (each)", r"upperarm_l", 2.7),
                            ("forearm (each)", r"(lowerarm|radius)_l", 1.6), ("hand (each)", r"(hand|index|middle|ring|pinky|thumb).*_l$", 0.6), ("thigh (each)", r"thigh_l", 14.2), ("shank (each)", r"calf_l", 4.3), ("foot (each)", r"(foot|ball)_l", 1.4)]:
        g = grp(pat)
        pct = 100 * sum(s["mass"] for s in g) / TOTAL_MASS
        print(f"  {label:24s} {sum(s['mass'] for s in g):6.2f} kg  {pct:5.1f}%" + (f"   (De Leva: {ref}%)" if ref else ""))
    for k, v in measured.items():
        if k.endswith("_l"):
            print(f"  {k}: {v}")
    print(f"  path points moved to the segment before their joint: {moved_pts[0]}")
    print(f"  total peak muscle force {fmax_tot / 1000:.0f} kN across {len(out_m)} lines; e.g. " + "; ".join(f"{m['name']} {m['fmax']:.0f} N" for m in out_m if m["name"] in ("left soleus", "left vastus lateralis", "left gluteus maximus", "long head of left biceps brachii"))[:400])
    print(f"wrote {out} ({out.stat().st_size // 1024} KB)")


if __name__ == "__main__":
    main()
