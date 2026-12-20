#!/usr/bin/env python3
"""Skeletal muscles for the game's human, measured from the BodyParts3D muscle meshes.

Each muscle mesh is laid against the bones of the same scanned body: where it touches bone is an attachment,
its two ends are origin and insertion, and its centreline between them is its path. Every point is then carried
into the game's rest pose with the bone it sits on (scripts/bodyparts3d_frame.py). Broad muscles become several
lines of action. Nothing here is typed in by hand except which meshes are not skeletal muscle.

  python3 scripts/build-human-musculature.py [--out assets/crew/musculature/muscles.json] [--png captures/musculature.png]
"""
from __future__ import annotations

import collections
import json
import pathlib
import re
import sys
import zipfile

import numpy as np
from scipy.spatial import cKDTree

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from bodyparts3d_frame import BP3D_CACHE, ISA_DIR, ROOT, Frame, parse_obj  # noqa: E402

TOUCH = 0.004          # a muscle vertex this close to bone (m) is on an attachment
NOT_SKELETAL = re.compile(
    r"papillary|rectus$|superior rectus|inferior rectus|medial rectus|lateral rectus|superior oblique|inferior oblique|palpebrae|"
    r"pharyn|palat|aryten|cricothyroid|aryepiglott|thyroarytenoid|vocalis|glossus|uvulae|perineal|levator ani|coccygeus|"
    r"sphincter|cremaster|detrusor|diaphragm|ileum|jejunum|retina|stapedius|tensor tympani|auricular|"
    r"hyoid|digastric|stylo|thyrohyoid|sternothyroid|platysma", re.I)
PART = re.compile(r"(head|part) of (left |right )?[a-z ]*(biceps|triceps|deltoid|pectoralis|trapezius|gastrocnemius|flexor|pronator|longus colli)|"
                  r"rectus femoris|vastus|iliotibial", re.I)


def classify():
    rows = [l.rstrip("\n").split("\t") for l in open(BP3D_CACHE / "isa_element_parts.txt")][1:]
    by, name, el = collections.defaultdict(set), {}, collections.defaultdict(list)
    for fma, n, fj in rows:
        by[fma].add(fj); name[fma] = n; el[fj].append(fma)
    leaf = {fj: name[min(fs, key=lambda f: len(by[f]))] for fj, fs in el.items()}
    muscles = {}
    for fj, n in leaf.items():
        if (fj in by["FMA5022"] or PART.search(n)) and not NOT_SKELETAL.search(n):
            muscles[fj] = n
    extra = {fj: leaf[fj] for key in ("FMA10446", "FMA21496", "FMA9721", "FMA54839", "FMA7646") for fj in by[key]}
    extra.update({fj: n for fj, n in leaf.items() if "costal cartilage" in n})
    skin = [fj for fj, n in leaf.items() if n == "skin"]
    return muscles, extra, skin


def main():
    out = pathlib.Path(next((a.split("=")[1] for a in sys.argv if a.startswith("--out=")), ROOT / "assets/crew/musculature/muscles.json"))
    png = next((a.split("=")[1] for a in sys.argv if a.startswith("--png=")), None)
    fr = Frame(physics=True)
    zf = zipfile.ZipFile(ISA_DIR / "isa_BP3D_4.0_obj_99.zip")
    stems = {pathlib.Path(n).stem: n for n in zf.namelist() if n.endswith(".obj")}
    muscles, extra, skin = classify()

    bone_ids, pts, tag = [], [], []
    depth = {}
    by_id = {b["id"]: b for b in fr.bones}
    for b in fr.bones:
        if b["index"] >= 202:
            continue
        v = fr.std[b["id"]][0]
        d, p = 0, b
        while p.get("parentId"):
            p = by_id[p["parentId"]]; d += 1
        depth[b["id"]] = d
        tag.append(np.full(len(v), len(bone_ids))); pts.append(v); bone_ids.append(b["id"])
    bone_tree = cKDTree(np.concatenate(pts)); bone_tag = np.concatenate(tag)
    # Free tendons and tracts (Achilles, iliotibial) extend the bone they are rooted in: a muscle that ends on one
    # of them is attached, through it, to that bone at the tendon's own footprint.
    tendon_foot = {}
    for fj, n in sorted(extra.items()):
        if not re.search(r"calcaneal tendon|iliotibial tract", n) or fj not in stems:
            continue
        tv = fr.bp_to_std(parse_obj(zf.read(stems[fj]))[0])
        d, nb = bone_tree.query(tv)
        close = d < max(TOUCH, np.percentile(d, 10))
        # Rooted in the most distal bone it reaches.
        cand = collections.Counter(bone_ids[i] for i in bone_tag[nb[close]])
        root = max(cand, key=lambda k: (depth[k], cand[k]))
        foot = tv[close & (np.array([bone_ids[i] for i in bone_tag[nb]]) == root)].mean(axis=0)
        tendon_foot[len(bone_ids)] = (root, foot, n)
        tag.append(np.full(len(tv), len(bone_ids))); pts.append(tv); bone_ids.append(root)
    tag = np.concatenate([np.asarray(t) for t in tag]); tree = cKDTree(np.concatenate(pts))
    print("tendons used as attachments:", "; ".join(f"{n} -> {r}" for r, _, n in tendon_foot.values()))

    result, skipped = [], []
    for fj, name in sorted(muscles.items(), key=lambda kv: kv[1]):
        if fj not in stems:
            skipped.append((name, "no mesh")); continue
        v_bp, f = parse_obj(zf.read(stems[fj]))
        v = fr.bp_to_std(v_bp)
        dist, near = tree.query(v)
        bone_of = tag[near]
        tri = v[f]
        vol = abs(float(np.einsum("ij,ij->i", tri[:, 0], np.cross(tri[:, 1], tri[:, 2])).sum()) / 6.0)
        touch = dist < TOUCH
        if touch.sum() < 6:
            touch = dist < np.percentile(dist, 12)   # a mesh that floats a little off the bone: its closest tenth
        c = v.mean(axis=0)
        w, vec = np.linalg.eigh(np.cov((v - c).T))
        axis = vec[:, -1]
        t = (v - c) @ axis
        # Attachment patches: touching vertices grouped by bone, each placed along the muscle's long axis.
        patches = []
        for bi in np.unique(bone_of[touch]):
            m = touch & (bone_of == bi)
            if m.sum() < 3:
                continue
            via = tendon_foot.get(int(bi))
            patches.append(dict(bone=bone_ids[bi], n=int(m.sum()), t=float(t[m].mean()), p=via[1] if via else v[m].mean(axis=0), junction=v[m].mean(axis=0) if via else None))
        ends_only = len(patches) < 2 or max(p["t"] for p in patches) - min(p["t"] for p in patches) < 0.25 * (t.max() - t.min())
        if ends_only:
            # A muscle whose mesh stops short of the bone: take whatever bone each tapered end points at.
            patches = []
            for m in (t <= np.percentile(t, 6), t >= np.percentile(t, 94)):
                bi = collections.Counter(bone_of[m]).most_common(1)[0][0]
                if float(np.median(dist[m])) > 0.03:
                    continue
                via = tendon_foot.get(int(bi))
                patches.append(dict(bone=bone_ids[bi], n=int(m.sum()), t=float(t[m].mean()), p=via[1] if via else v[m].mean(axis=0), junction=v[m].mean(axis=0) if via else None))
            if len(patches) == 2 and patches[0]["bone"] == patches[1]["bone"]:
                patches = patches[:1]
        if len(patches) < 2:
            skipped.append((name, f"reaches {len(patches)} bone(s)")); continue
        t_lo, t_hi = min(p["t"] for p in patches), max(p["t"] for p in patches)
        span = t_hi - t_lo
        if span < 0.25 * (t.max() - t.min()):
            skipped.append((name, "attachments at one end only")); continue
        lo = [p for p in patches if p["t"] < t_lo + 0.35 * span]
        hi = [p for p in patches if p["t"] > t_hi - 0.35 * span]
        if not lo or not hi:
            skipped.append((name, "no two ends")); continue
        # Origin is the end nearer the trunk in the skeleton's hierarchy.
        dl = np.average([depth[p["bone"]] for p in lo], weights=[p["n"] for p in lo])
        dh = np.average([depth[p["bone"]] for p in hi], weights=[p["n"] for p in hi])
        origin, insertion = (lo, hi) if dl <= dh else (hi, lo)
        keep = lambda ps: [p for p in sorted(ps, key=lambda p: -p["n"]) if p["n"] >= 0.08 * max(q["n"] for q in ps)][:6]
        origin, insertion = keep(origin), keep(insertion)
        ins = insertion[0]
        # One line from every origin patch to the main insertion, and one from the main origin to every further
        # insertion (a muscle with several tendons, such as a finger flexor, pulls on each bone it reaches).
        to, ti = sum(p["n"] for p in origin), sum(p["n"] for p in insertion)
        pairs = [(o, ins, (o["n"] / to) * (ins["n"] / ti)) for o in origin] + [(origin[0], i2, (origin[0]["n"] / to) * (i2["n"] / ti)) for i2 in insertion[1:]]
        wsum = sum(w for _, _, w in pairs)
        lines = []
        for o, i2, wgt in pairs:
            a, b = o["p"], i2["p"]
            ab = b - a
            L = np.linalg.norm(ab)
            if L < 1e-4:
                continue
            u = (v - a) @ ab / (L * L)
            off = np.linalg.norm((v - a) - np.outer(u, ab), axis=1)
            path = [dict(bone=o["bone"], std=a)]
            n_via = max(1, min(6, int(L / 0.035)))
            for k in range(1, n_via + 1):
                s0, s1, sm = (k - 0.5) / (n_via + 1), (k + 0.5) / (n_via + 1), k / (n_via + 1)
                slab = (u >= s0) & (u < s1)
                # Follow this line's own slip of the muscle: wide near the shared belly, narrow toward its tendon.
                mm = slab & (off < 0.04 * (1 - sm) + 0.009 * sm)
                if mm.sum() < 4:
                    mm = slab
                if mm.sum() < 4:
                    continue
                q = v[mm].mean(axis=0)
                _, nb = tree.query(q)
                path.append(dict(bone=bone_ids[tag[nb]], std=q))
            if i2.get("junction") is not None:
                path.append(dict(bone=i2["bone"], std=i2["junction"]))
            path.append(dict(bone=i2["bone"], std=b))
            lines.append(dict(share=wgt / wsum, points=path))
        if not lines:
            skipped.append((name, "degenerate")); continue
        side = "l" if " left " in f" {name} " else ("r" if " right " in f" {name} " else "m")
        for ln in lines:
            for p in ln["points"]:
                p["ww"] = fr.to_ww(p["bone"], p["std"])[0]
            pw = np.array([p["ww"] for p in ln["points"]])
            ln["length"] = float(np.linalg.norm(np.diff(pw, axis=0), axis=1).sum())
        result.append(dict(name=name, element=fj, side=side, volume=vol, origin=[o["bone"] for o in origin], insertion=[i2["bone"] for i2 in insertion], lines=lines))

    # ---- muscles the scan lacks, placed from bony landmarks (authored, not measured) -----------------------------
    # Peak force and fibre length from Holzbaur et al. 2005 (latissimus) and Christophy et al. 2012 (trunk).
    def B(bid): return fr.std[bid][0]
    def extreme(bid, w):                       # the bone's vertex furthest along direction w
        v = B(bid); return v[np.argmax(v @ np.asarray(w, dtype=float))]
    def landmark_muscle(name, side_tag, fmax, fibre_cm, lines_spec):
        lf = fibre_cm / 100.0
        lines = []
        for pts in lines_spec:
            path = [dict(bone=b, std=np.asarray(p, dtype=float)) for b, p in pts]
            for p in path:
                p["ww"] = fr.to_ww(p["bone"], p["std"])[0]
            pw = np.array([p["ww"] for p in path])
            lines.append(dict(share=1.0 / len(lines_spec), points=path, length=float(np.linalg.norm(np.diff(pw, axis=0), axis=1).sum())))
        result.append(dict(name=name, element="landmarks", side=side_tag, volume=fmax * lf / 60.0e4, origin=[lines_spec[0][0][0]], insertion=[lines_spec[0][-1][0]], lines=lines))
    for sgn, sd, word in ((1.0, "l", "left"), (-1.0, "r", "right")):
        hum = B(f"humerus_{sd}")
        top, bot = hum[:, 1].max(), hum[:, 1].min()
        slab = hum[(hum[:, 1] < top - 0.10 * (top - bot)) & (hum[:, 1] > top - 0.18 * (top - bot))]
        groove = slab[np.argmax(slab[:, 2] - sgn * slab[:, 0])]                    # front, toward the midline
        crest_back = extreme(f"os_coxae_{sd}", [0.0, 1.0, -0.8])                    # top of the iliac crest, behind
        crest_front = extreme(f"os_coxae_{sd}", [sgn * 0.4, 1.0, 0.6])
        psis = extreme(f"os_coxae_{sd}", [-sgn * 0.3, 0.5, -1.0])
        pubis = extreme(f"os_coxae_{sd}", [-sgn * 1.0, -0.3, 1.0])
        spin = lambda vb: extreme(vb, [0.0, 0.0, -1.0])                             # tip of the spinous process
        side_of = lambda bid, w: extreme(bid, w)
        wrap = side_of(f"costa_09_{sd}", [sgn * 0.7, 0.0, -0.7])                    # round the back of the lower ribs
        landmark_muscle(f"{word} latissimus dorsi", sd, 1060.0, 27.0, [
            [("vertebra_T8", spin("vertebra_T8")), (f"costa_08_{sd}", side_of(f"costa_08_{sd}", [sgn * 0.7, 0.0, -0.7])), (f"humerus_{sd}", groove)],
            [("vertebra_L1", spin("vertebra_L1")), (f"costa_09_{sd}", wrap), (f"humerus_{sd}", groove)],
            [(f"os_coxae_{sd}", crest_back), (f"costa_10_{sd}", side_of(f"costa_10_{sd}", [sgn * 0.8, 0.0, -0.5])), (f"humerus_{sd}", groove)]])
        r5, r7 = extreme(f"costa_05_{sd}", [0, 0, 1.0]), extreme(f"costa_07_{sd}", [0, 0, 1.0])
        # Stay inside the anterior abdominal wall rather than projecting in front of the skin: linear from pubis to
        # the lower ribs with a slight 8 mm anterior curve gives ~85-110 mm lumbar leverage without bowstringing.
        # Place the mid-wall points near L3 (spine_01) and T12/L1 (spine_02) so neither sits far below its pivot.
        belly = lambda t: np.array([sgn * 0.035, pubis[1] + t * (r7[1] - pubis[1]), pubis[2] + t * (r7[2] - pubis[2]) + 0.008 * np.sin(np.pi * t)])
        landmark_muscle(f"{word} rectus abdominis", sd, 400.0, 30.0, [
            [(f"os_coxae_{sd}", pubis), ("vertebra_L3", belly(0.45)), ("vertebra_L1", belly(0.75)), (f"costa_07_{sd}", r7)],
            [(f"os_coxae_{sd}", pubis), ("vertebra_L3", belly(0.45)), ("vertebra_L1", belly(0.75)), (f"costa_05_{sd}", r5)]])
        sheath = np.array([sgn * 0.055, pubis[1] + 0.65 * (r7[1] - pubis[1]), pubis[2] + 0.65 * (r7[2] - pubis[2])])
        landmark_muscle(f"{word} internal oblique", sd, 500.0, 10.0, [
            [(f"os_coxae_{sd}", crest_front), (f"costa_10_{sd}", extreme(f"costa_10_{sd}", [0, 0, 1.0]))],
            [(f"os_coxae_{sd}", crest_front), ("vertebra_L1", sheath)]])
        # Anterior hyoid strap (infrahyoid sternohyoid/omohyoid/sternothyroid + suprahyoid digastric/geniohyoid):
        # absent from the scan, leaving head forward-nod at 11% of real strength. Anchored on the real bones.
        manub = extreme("manubrium_sterni", [sgn * 0.3, 1.0, 0.6])
        hyoid = extreme("os_hyoideum", [sgn * 0.6, 0.0, 1.0])
        chin = extreme("mandibula", [sgn * 0.5, -1.0, 0.4])
        landmark_muscle(f"{word} hyoid strap", sd, 90.0, 12.0, [
            [("manubrium_sterni", manub), ("os_hyoideum", hyoid), ("mandibula", chin)]])
        landmark_muscle(f"{word} quadratus lumborum", sd, 300.0, 7.0, [
            [(f"os_coxae_{sd}", crest_back), (f"costa_12_{sd}", extreme(f"costa_12_{sd}", [sgn * 0.3, 0, -1.0]))],
            [(f"os_coxae_{sd}", crest_back), ("vertebra_L2", extreme("vertebra_L2", [sgn, 0, 0]))]])
        landmark_muscle(f"{word} multifidus", sd, 500.0, 6.0, [
            [(f"os_coxae_{sd}", psis), ("vertebra_L3", spin("vertebra_L3"))],
            [("sacrum", extreme("sacrum", [sgn * 0.3, 0.3, -1.0])), ("vertebra_L1", spin("vertebra_L1"))],
            [("vertebra_L2", extreme("vertebra_L2", [sgn, 0, -0.3])), ("vertebra_T11", spin("vertebra_T11"))]])

    # ---- hand tendons: routed along the bones the way retinacula and finger pulleys hold them ---------------------
    # A tendon's leverage at the wrist and at each knuckle comes from the ligaments that keep it against the bone:
    # flexors on the palm side, extensors on the back. The scan has no pulleys (only the wrist's flexor retinaculum),
    # so from the wrist onward each of these muscles' lines is laid along its finger's bones at the bone surface,
    # on the side its name says, to the bone anatomy gives as its insertion. (Rule-based, not measured.)
    ROUTE = {  # name: (side, rays, last bone: 'dist' | 'med' | 'prox' | 'mc')
        "flexor digitorum profundus": ("palmar", (2, 3, 4, 5), "dist"), "extensor digitorum": ("dorsal", (2, 3, 4, 5), "dist"),
        "flexor digitorum superficialis": ("palmar", (2, 3, 4, 5), "med"),
        "extensor indicis": ("dorsal", (2,), "dist"), "extensor digiti minimi": ("dorsal", (5,), "dist"),
        "flexor pollicis longus": ("palmar", (1,), "dist"), "extensor pollicis longus": ("dorsal", (1,), "dist"),
        "extensor pollicis brevis": ("dorsal", (1,), "prox"), "abductor pollicis longus": ("dorsal", (1,), "mc"),
        "flexor carpi radialis": ("palmar", (2,), "mc"), "humeral head of flexor carpi ulnaris": ("palmar", (5,), "mc"), "palmaris longus": ("palmar", (3,), "mc"),
        "extensor carpi radialis longus": ("dorsal", (2,), "mc"), "extensor carpi radialis brevis": ("dorsal", (3,), "mc"), "extensor carpi ulnaris": ("dorsal", (5,), "mc"),
    }
    def unit(x): return x / max(np.linalg.norm(x), 1e-9)
    routed = 0
    for m in result:
        base = re.sub(r"\b(left|right) ", "", m["name"])
        if base not in ROUTE or m["side"] not in ("l", "r"):
            continue
        side, rays, last = ROUTE[base]
        sd = m["side"]
        wrist = 0.5 * (B(f"lunatum_{sd}").mean(axis=0) + B(f"capitatum_{sd}").mean(axis=0))
        def ends(bid):
            v = B(bid); d = np.linalg.norm(v - wrist, axis=1)
            return v[d <= np.percentile(d, 15)].mean(axis=0), v[d >= np.percentile(d, 85)].mean(axis=0)
        mc2, mc5, (m3a, m3b) = ends(f"metacarpale_2_{sd}")[0], ends(f"metacarpale_5_{sd}")[0], ends(f"metacarpale_3_{sd}")
        palm = unit(np.cross(mc5 - mc2, m3b - m3a))
        if palm[2] < 0: palm = -palm                      # in the scanned posture the palms face forward
        prox = max(m["lines"], key=lambda l: l["share"])["points"]
        prox = [p for p in prox if re.match(r"(humerus|ulna|radius|scapula)_", p["bone"])]
        if not prox:
            continue
        new_lines = []
        for k in rays:
            chain = [f"metacarpale_{k}_{sd}", f"phalanx_prox_{k}_{sd}"] + ([f"phalanx_med_{k}_{sd}"] if k != 1 else []) + [f"phalanx_dist_{k}_{sd}"]
            stop = {"mc": 0, "prox": 1, "med": 2, "dist": len(chain) - 1}[last]
            mc_a, mc_b = ends(chain[0])
            # The thumb is turned a quarter turn: its pad faces the fingers, so its "palm side" is toward the index ray.
            n_side = palm if k != 1 else unit(0.6 * palm + 0.8 * unit(mc2 - mc_a - np.dot(mc2 - mc_a, unit(mc_b - mc_a)) * unit(mc_b - mc_a)))
            sgn = 1.0 if side == "palmar" else -1.0
            path = [dict(bone=p["bone"], std=np.asarray(p["std"], dtype=float)) for p in prox]
            across = mc_a - wrist; across = across - np.dot(across, palm) * palm
            # The wrist's retinacula: one point on the end of the radius and one on the carpus, a centimetre either
            # side of the joint and 14 mm off its centre. (One point at the joint itself let a tendon's leverage
            # fall to nothing as the wrist bent its way: the extensors lost hold of a flexed wrist and it ran to its stop.)
            r_near, r_far = ends(f"radius_{sd}")
            fore = unit(wrist - r_far)
            lateral = 0.75 * across * 0.5
            path.append(dict(bone=f"radius_{sd}", std=wrist - 0.010 * fore + lateral + sgn * 0.014 * palm))
            path.append(dict(bone=f"capitatum_{sd}", std=wrist + 0.010 * fore + lateral + sgn * 0.014 * palm))
            for bi, bone in enumerate(chain[: stop + 1]):
                a0, b0 = ends(bone)
                v = B(bone); ax = unit(b0 - a0)
                along = (v - a0) @ ax / max(np.linalg.norm(b0 - a0), 1e-9)
                radial = np.linalg.norm((v - a0) - np.outer((v - a0) @ ax, ax), axis=1)
                # A tendon clears the swollen end of the bone it passes, not just the shaft.
                r_a = float(np.percentile(radial[along < 0.3], 90)) if (along < 0.3).any() else float(np.median(radial))
                r_b = float(np.percentile(radial[along > 0.7], 90)) if (along > 0.7).any() else float(np.median(radial))
                if bi == stop:
                    if last != "mc":
                        path.append(dict(bone=bone, std=a0 + 0.10 * (b0 - a0) + sgn * (r_a + 0.002) * n_side))
                    path.append(dict(bone=bone, std=a0 + (0.12 if last == "mc" else 0.3) * (b0 - a0) + sgn * (r_a + 0.002) * n_side))
                else:
                    # Pulleys hold a finger tendon against the bone right up to each joint: a point just past the
                    # bone's near end, one at mid-shaft and one over its far end (the head the next bone turns on).
                    # Pinned only at a fifth and four fifths of the bone, the straight run between bones cut across
                    # the knuckle as it bent, and a flexor's pull there reversed.
                    r_m = float(np.median(radial[(along > 0.35) & (along < 0.65)])) if ((along > 0.35) & (along < 0.65)).any() else min(r_a, r_b)
                    path.append(dict(bone=bone, std=a0 + 0.10 * (b0 - a0) + sgn * (r_a + 0.002) * n_side))
                    path.append(dict(bone=bone, std=a0 + 0.50 * (b0 - a0) + sgn * (r_m + 0.002) * n_side))
                    path.append(dict(bone=bone, std=a0 + 0.94 * (b0 - a0) + sgn * (r_b + 0.002) * n_side))
            for p in path:
                p["ww"] = fr.to_ww(p["bone"], p["std"])[0]
            pw = np.array([p["ww"] for p in path])
            new_lines.append(dict(share=1.0 / len(rays), points=path, length=float(np.linalg.norm(np.diff(pw, axis=0), axis=1).sum())))
        m["lines"] = new_lines; routed += 1
    print(f"hand tendons routed along the bones: {routed} muscles")

    # ---- ligaments that carry load across a joint this body has (authored from landmarks) -------------------------
    # Plantar fascia: heel to the bases of the toes, under the heads of the metatarsals. It is what stops the toes
    # bending up freely and, by tightening as they do, stiffens the arch at push-off (Hicks' windlass).
    # About 1.5 kN across the band at 6% strain (Kitaoka et al. 1994).
    ligaments = []
    for sd, word in (("l", "left"), ("r", "right")):
        cal = B(f"calcaneus_{sd}")
        heel = cal[np.argmin(cal[:, 1] + 0.5 * cal[:, 2])]          # low and to the rear
        for ray in (1, 3, 5):
            mt, ph = B(f"metatarsale_{ray}_{sd}"), B(f"phalanx_pedis_prox_{ray}_{sd}")
            head = mt[np.argsort(-mt[:, 2])[:15]]                    # the forward end of the metatarsal
            under = head[np.argmin(head[:, 1])] + np.array([0.0, -0.004, 0.0])
            base = ph[np.argsort(ph[:, 2])[:12]]
            toe = base[np.argmin(base[:, 1])] + np.array([0.0, -0.002, 0.004])
            path = [dict(bone=f"calcaneus_{sd}", std=heel), dict(bone=f"metatarsale_{ray}_{sd}", std=under), dict(bone=f"phalanx_pedis_prox_{ray}_{sd}", std=toe)]
            ligaments.append(dict(name=f"{word} plantar fascia", side=sd, fmax=500.0, points=[dict(bone=p["bone"], p=[round(float(x), 5) for x in fr.to_ww(p["bone"], p["std"])[0]]) for p in path]))

    n_lines = sum(len(m["lines"]) for m in result)
    print(f"{len(muscles)} skeletal muscle meshes; {len(result)} placed on the skeleton as {n_lines} lines of action; {len(skipped)} not placed")
    why = collections.Counter(r for _, r in skipped)
    print("  not placed:", dict(why))
    print("  e.g.", "; ".join(f"{n} ({r})" for n, r in skipped[:14]))
    print(f"  total muscle volume placed {sum(m['volume'] for m in result) * 1000:.1f} L")
    for probe in ("left gluteus maximus", "long head of left biceps brachii", "left soleus", "left vastus lateralis", "left tibialis anterior", "left supraspinatus", "left flexor digitorum profundus", "left iliocostalis lumborum"):
        m = next((m for m in result if m["name"] == probe), None)
        if m:
            print(f"  {probe}: {m['volume'] * 1e6:.0f} cm3, {', '.join(m['origin'])} -> {', '.join(m['insertion'])}, {len(m['lines'])} line(s), {m['lines'][0]['length'] * 100:.1f} cm, {len(m['lines'][0]['points'])} points")
        else:
            print(f"  {probe}: NOT PLACED")
    out.parent.mkdir(parents=True, exist_ok=True)
    js = dict(source="BodyParts3D 4.0 (isa), DBCLS, CC BY-SA 2.1 JP", frame="waterworld rest pose (CREW_REST_MALE_PLACES)", touch=TOUCH,
              muscles=[dict(name=m["name"], element=m["element"], side=m["side"], volumeM3=round(m["volume"], 9), origin=m["origin"], insertion=m["insertion"],
                            lines=[dict(share=round(l["share"], 4), restLength=round(l["length"], 5), points=[dict(bone=p["bone"], p=[round(float(x), 5) for x in p["ww"]], s=[round(float(x), 5) for x in p["std"]]) for p in l["points"]]) for l in m["lines"]]) for m in result],
              ligaments=ligaments, notPlaced=[dict(name=n, why=r) for n, r in skipped])
    out.write_text(json.dumps(js))
    print(f"wrote {out} ({out.stat().st_size // 1024} KB)")

    if png:
        from PIL import Image, ImageDraw
        W, H, S = 1500, 1000, 520
        img = Image.new("RGB", (W, H), (245, 245, 248)); dr = ImageDraw.Draw(img)
        views = [((0, 1), 380, "front"), ((2, 1), 1130, "side")]
        for (ax, ay), cx, _ in views:
            for b in fr.bones:
                if b["index"] >= 202:
                    continue
                ww, _f = fr.bone_ww(b["id"])
                for x, y in ww[::3][:, [ax, ay]]:
                    dr.point((cx + x * S, H - 40 - y * S), fill=(120, 118, 105))
            for m in result:
                col = (190, 40, 40) if m["side"] == "l" else ((40, 70, 190) if m["side"] == "r" else (40, 140, 60))
                for l in m["lines"]:
                    pw = [(cx + p["ww"][ax] * S, H - 40 - p["ww"][ay] * S) for p in l["points"]]
                    dr.line(pw, fill=col, width=1)
        pathlib.Path(png).parent.mkdir(parents=True, exist_ok=True)
        img.save(png)
        print(f"wrote {png}")


if __name__ == "__main__":
    main()
