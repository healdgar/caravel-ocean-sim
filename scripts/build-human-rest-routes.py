#!/usr/bin/env python3
"""Moves muscle centreline points that lie inside bone out into the muscle's own flesh.

A line's points are the centroids of slices of its BodyParts3D muscle mesh. Where a muscle is wrapped round a bone
(deltoid over the head of the humerus, the glutei and vasti round the femur, soleus behind the tibia) the centroid of a
crescent-shaped slice falls inside the bone. This step moves each such point, in the rest posture, to the middle of the
muscle's thickness on the side of the bone where the muscle's mesh actually lies. Where the mesh gives no side (it
surrounds the bone, or the line has no mesh) the point is moved to the nearest bone surface.

Runs after scripts/build-human-body.py and scripts/build-human-bone-occupancy.py; rewrites the points in body-male.json.
  python3 scripts/build-human-rest-routes.py
"""
from __future__ import annotations
import json
import pathlib
import sys
import zipfile
import numpy as np
from scipy.spatial import cKDTree

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from bodyparts3d_frame import ISA_DIR, ROOT, Frame, parse_obj  # noqa: E402

CLEAR = 0.003      # a point this far outside bone is left alone
NEAR = 0.045       # flesh within this distance of the point speaks for which side the muscle lies on
SLAB = 0.012


def main():
    fr = Frame(physics=True)
    body_path = ROOT / "assets/crew/human-body/body-male.json"
    body = json.loads(body_path.read_text())
    occ = json.loads((ROOT / "assets/crew/human-body/bone-occupancy-male.json").read_text())
    raw = np.frombuffer((ROOT / "assets/crew/human-body/bone-occupancy-male.bin").read_bytes(), dtype='<i2')
    pitch = occ["pitch"]
    grids = [(np.array(g["origin"]), np.array(g["dims"]), raw[g["offset"]:g["offset"] + g["bytes"]].reshape(g["dims"])) for g in occ["segments"] if g]

    def sdf(p):  # signed distance (m) from rest-frame points to the nearest bone; +0.07 where no grid reaches
        p = np.atleast_2d(p); out = np.full(len(p), 0.07)
        for o, d, a in grids:
            ijk = np.round(p / pitch).astype(int) - o
            ok = np.all((ijk >= 0) & (ijk < d), axis=1)
            if ok.any():
                out[ok] = np.minimum(out[ok], a[tuple(ijk[ok].T)] * occ["unit"])
        return out

    # Muscle meshes in the rest frame: each vertex is carried by the bone nearest it, as the builders carry points.
    musc = json.loads((ROOT / "assets/crew/musculature/muscles.json").read_text())
    element = {m["name"]: m["element"] for m in musc["muscles"]}
    zf = zipfile.ZipFile(ISA_DIR / "isa_BP3D_4.0_obj_99.zip")
    stems = {pathlib.Path(n).stem: n for n in zf.namelist() if n.endswith(".obj")}
    bone_ids, pts, tag = [], [], []
    for b in fr.bones:
        if b["index"] >= 202:
            continue
        v = fr.std[b["id"]][0]
        tag.append(np.full(len(v), len(bone_ids))); pts.append(v); bone_ids.append(b["id"])
    bone_tree, bone_tag = cKDTree(np.concatenate(pts)), np.concatenate(tag)
    mesh_cache = {}

    def flesh(name):
        if name not in mesh_cache:
            el = element.get(name)
            if not el or el not in stems:
                mesh_cache[name] = None
            else:
                v = fr.bp_to_std(parse_obj(zf.read(stems[el]))[0])
                _, nb = bone_tree.query(v)
                w = np.zeros_like(v)
                for t in np.unique(bone_tag[nb]):
                    m = bone_tag[nb] == t
                    w[m] = fr.to_ww(bone_ids[t], v[m])
                d = sdf(w)
                mesh_cache[name] = (w[d > 0.001], w[d < 0.003])
        return mesh_cache[name]

    moved = by_mesh = by_surface = ends = dropped = patched = undone = 0
    worst = []
    for m in body["muscles"]:
        # A point where the line doubles back on itself (the join of a muscle's own centreline to a free tendon's
        # footprint) is no part of the route.
        pts = m["points"]
        k = 1
        while k < len(pts) - 1 and len(pts) > 3:
            a0, b0, c0 = (np.array(pts[k + d]["p"], dtype=float) for d in (-1, 0, 1))
            u, w = b0 - a0, c0 - b0
            if (u @ w) < -0.5 * np.linalg.norm(u) * np.linalg.norm(w) and pts[k]["seg"] == pts[k + 1]["seg"] and not pts[k].get("strap"):
                del pts[k]; dropped += 1; k = max(1, k - 1)
            else:
                k += 1
        # An attachment is where the muscle's mesh meets the bone: the middle of the patch of its surface that lies on
        # bone near the line's end (not the centroid of its last slice, which lies inside the bone or off it). Taking
        # the far end of the patch instead put the deltoid's origin on the base of the acromion, 35 mm inside the
        # shoulder, and its route then snapped round the head of the humerus; muscles whose bellies lie against the
        # bone beyond their attachment (the heads of gastrocnemius) are given landmarks in build-human-body.py. Failing a patch, an end buried in bone comes out to the surface on the
        # side the muscle leaves it.
        touch = (flesh(m["name"]) or (None, None))[1]
        before = [list(q["p"]) for q in pts]
        span0 = sum(np.linalg.norm(np.array(pts[i + 1]["p"]) - np.array(pts[i]["p"])) for i in range(len(pts) - 1))
        for e, nxt in ((0, 1), (len(pts) - 1, len(pts) - 2)):
            p = np.array(pts[e]["p"], dtype=float); q = np.array(pts[nxt]["p"], dtype=float)
            if pts[e].get("landmark"):
                continue  # an attachment placed on a bony landmark stays there
            if touch is not None and len(touch) and not pts[e].get("strap") and not pts[nxt].get("strap"):
                patch = touch[np.linalg.norm(touch - p, axis=1) < 0.04]
                if len(patch) >= 5:
                    mid = patch[np.argmin(np.linalg.norm(patch - patch.mean(axis=0), axis=1))]
                    if np.linalg.norm(mid - p) > 0.003:
                        pts[e]["p"] = [round(float(v), 5) for v in mid]; patched += 1; p = mid
            if sdf(p)[0] < -0.002 and np.linalg.norm(q - p) > 0.004:
                t = np.arange(0.0, np.linalg.norm(q - p), 0.001); u = (q - p) / np.linalg.norm(q - p)
                out = np.nonzero(sdf(p + np.outer(t, u)) >= 0.0)[0]
                if len(out) and t[out[0]] < 0.03:
                    pts[e]["p"] = [round(float(v), 5) for v in p + u * t[out[0]]]; ends += 1
        # A short muscle whose two attachments were both drawn toward the middle of one small contact must not be
        # shortened to nothing: if moving its ends took more than 30% off its length, they go back where they were.
        span1 = sum(np.linalg.norm(np.array(pts[i + 1]["p"]) - np.array(pts[i]["p"])) for i in range(len(pts) - 1))
        if span1 < 0.7 * span0:
            for q, old in zip(pts, before):
                q["p"] = old
            undone += 1
        P = np.array([q["p"] for q in m["points"]], dtype=float)
        if len(P) < 3:
            continue
        d = sdf(P)
        for i in range(1, len(P) - 1):
            if d[i] >= CLEAR or m["points"][i].get("landmark"):
                continue
            p = P[i]
            along = P[i + 1] - P[i - 1]; along = along / max(np.linalg.norm(along), 1e-9)
            new, fl = None, (flesh(m["name"]) or (None, None))[0]
            if fl is not None and len(fl):
                rel = fl - p
                near = rel[(np.abs(rel @ along) < SLAB) & (np.linalg.norm(rel, axis=1) < NEAR)]
                if len(near) >= 6:
                    near = near - np.outer(near @ along, along)
                    u = (near / np.maximum(np.linalg.norm(near, axis=1, keepdims=True), 1e-9)).mean(axis=0)
                    if np.linalg.norm(u) > 0.3:      # the flesh lies to one side of the bone here
                        u = u / np.linalg.norm(u)
                        t = np.arange(0.0, 0.06, 0.001)
                        out = np.nonzero(sdf(p + np.outer(t, u)) >= 0.0)[0]
                        if len(out):
                            t0 = t[out[0]]
                            cone = near[(near @ u) > 0.87 * np.linalg.norm(near, axis=1)]
                            t1 = float(np.max(cone @ u)) if len(cone) else t0
                            new = p + u * (0.5 * (t0 + t1) if t1 > t0 + 0.004 else t0 + 0.004); by_mesh += 1
            if new is None:                          # no side from the mesh: out through the nearest bone surface
                x = p.copy()
                for _ in range(40):
                    if sdf(x)[0] >= CLEAR:
                        break
                    h = 0.003
                    g = np.array([sdf(x + e * h)[0] - sdf(x - e * h)[0] for e in np.eye(3)])
                    x = x + 0.002 * (g / max(np.linalg.norm(g), 1e-9) if np.linalg.norm(g) > 1e-9 else along)
                new = x; by_surface += 1
            worst.append((float(np.linalg.norm(new - p)), m["name"]))
            m["points"][i]["p"] = [round(float(v), 5) for v in new]; moved += 1
    body_path.write_text(json.dumps(body))
    worst.sort(reverse=True)
    print(f"rest routes: {patched} attachments set at the middle of the muscle's contact with the bone, {ends} buried ones brought to the surface, {dropped} doubled-back points dropped, {undone} short lines left as they were")
    print(f"rest routes: {moved} points moved out of bone ({by_mesh} into the muscle's flesh by its mesh, {by_surface} to the nearest bone surface)")
    print("  furthest moved: " + "; ".join(f"{n} {d * 1000:.0f} mm" for d, n in worst[:6]))


if __name__ == "__main__":
    main()
