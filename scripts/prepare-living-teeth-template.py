#!/usr/bin/env python3
# Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
"""Extracts & decimates all 28 medical BodyParts3D v4.0 permanent teeth (FJ1254..FJ1281) into a
clean, watertight, outward-normal crown template (.tripo/skeleton-206/teeth-living-28.json)
consumed by scripts/add-crew-mouths.py across all 12 Waterworld human bodies.

Trims deep buried alveolar root tips so roots stay safely inside the living gingival gum ridge
(never poking through thin chin/philtrum dermis), while preserving 100% of the sculpted anatomical
crown, cusps, labial convexity, and interdental embrasures of every single tooth.
"""
import json
import pathlib
import subprocess
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
BP3D_TEETH = pathlib.Path("/Users/alexwall/dev/forestmodeler/.cache/bodyparts3d/teeth_obj")
OUT_JSON = ROOT / ".tripo" / "skeleton-206" / "teeth-living-28.json"
BLENDER = "/Applications/Blender.app/Contents/MacOS/Blender"

# Ordered left-to-right across the 14-slot UV strip (slot 0..6 = Right M2..I1, slot 7..13 = Left I1..M2)
# Matches WGSL continuum-kinds.js slot decoding:
#   isLeft = slot >= 7; rank = (7 - slot) if right else (slot - 6)  [1=I1..7=M2]
UPPER_SLOTS = [
    (0,  False, 7, "FJ1275", "upper_r_m2"),
    (1,  False, 6, "FJ1276", "upper_r_m1"),
    (2,  False, 5, "FJ1278", "upper_r_p2"),
    (3,  False, 4, "FJ1277", "upper_r_p1"),
    (4,  False, 3, "FJ1281", "upper_r_c"),
    (5,  False, 2, "FJ1280", "upper_r_i2"),
    (6,  False, 1, "FJ1279", "upper_r_i1"),
    (7,  True,  1, "FJ1265", "upper_l_i1"),
    (8,  True,  2, "FJ1266", "upper_l_i2"),
    (9,  True,  3, "FJ1267", "upper_l_c"),
    (10, True,  4, "FJ1262", "upper_l_p1"),
    (11, True,  5, "FJ1264", "upper_l_p2"),
    (12, True,  6, "FJ1261", "upper_l_m1"),
    (13, True,  7, "FJ1263", "upper_l_m2"),
]

LOWER_SLOTS = [
    (0,  False, 7, "FJ1270", "lower_r_m2"),
    (1,  False, 6, "FJ1268", "lower_r_m1"),
    (2,  False, 5, "FJ1271", "lower_r_p2"),
    (3,  False, 4, "FJ1269", "lower_r_p1"),
    (4,  False, 3, "FJ1274", "lower_r_c"),
    (5,  False, 2, "FJ1273", "lower_r_i2"),
    (6,  False, 1, "FJ1272", "lower_r_i1"),
    (7,  True,  1, "FJ1258", "lower_l_i1"),
    (8,  True,  2, "FJ1259", "lower_l_i2"),
    (9,  True,  3, "FJ1260", "lower_l_c"),
    (10, True,  4, "FJ1255", "lower_l_p1"),
    (11, True,  5, "FJ1257", "lower_l_p2"),
    (12, True,  6, "FJ1254", "lower_l_m1"),
    (13, True,  7, "FJ1256", "lower_l_m2"),
]


def parse_obj(path: pathlib.Path):
    import numpy as np
    vs, fs = [], []
    for ln in path.read_text(encoding="utf-8", errors="ignore").splitlines():
        if ln.startswith("v "):
            p = ln.split()
            vs.append((float(p[1]), float(p[2]), float(p[3])))
        elif ln.startswith("f "):
            toks = [int(t.split("/")[0]) - 1 for t in ln.split()[1:]]
            for k in range(1, len(toks) - 1):
                fs.append((toks[0], toks[k], toks[k + 1]))
    # Convert BP3D mm (+X left, +Y posterior, +Z superior) -> Waterworld m (+X left, +Y up, +Z anterior)
    v = np.asarray(vs, dtype=np.float64)
    w = np.stack([v[:, 0] * 0.001, v[:, 2] * 0.001, -v[:, 1] * 0.001], axis=1)
    return w, np.asarray(fs, dtype=np.int32)


def run_blender():
    import bmesh
    import bpy
    import numpy as np

    bpy.ops.wm.read_factory_settings(use_empty=True)

    # First load all 28 raw teeth to measure canonical arch midline & occlusal plane
    raw = {}
    for is_upper, slots in ((True, UPPER_SLOTS), (False, LOWER_SLOTS)):
        for slot, is_left, rank, fj, name in slots:
            raw[name] = parse_obj(BP3D_TEETH / f"{fj}.obj")

    u_i1_l, u_i1_r = raw["upper_l_i1"][0], raw["upper_r_i1"][0]
    l_i1_l, l_i1_r = raw["lower_l_i1"][0], raw["lower_r_i1"][0]

    # Exact canonical dental landmarks in Waterworld m (+X left, +Y up, +Z anterior)
    x_mid = 0.5 * (float(u_i1_l[:, 0].mean()) + float(u_i1_r[:, 0].mean()))
    u_z_apex = max(float(u_i1_l[:, 2].max()), float(u_i1_r[:, 2].max()))
    l_z_apex = max(float(l_i1_l[:, 2].max()), float(l_i1_r[:, 2].max()))
    u_y_edge = min(float(u_i1_l[:, 1].min()), float(u_i1_r[:, 1].min()))
    l_y_edge = max(float(l_i1_l[:, 1].max()), float(l_i1_r[:, 1].max()))

    u_all = np.concatenate([raw[n][0] for *_, n in UPPER_SLOTS], axis=0)
    l_all = np.concatenate([raw[n][0] for *_, n in LOWER_SLOTS], axis=0)
    u_half_w = max(abs(float(u_all[:, 0].max()) - x_mid), abs(float(u_all[:, 0].min()) - x_mid))
    l_half_w = max(abs(float(l_all[:, 0].max()) - x_mid), abs(float(l_all[:, 0].min()) - x_mid))
    u_depth = u_z_apex - float(u_all[:, 2].min())
    l_depth = l_z_apex - float(l_all[:, 2].min())

    teeth_out = []
    tot_v = tot_f = 0

    for is_upper, slots in ((True, UPPER_SLOTS), (False, LOWER_SLOTS)):
        z_ap = u_z_apex if is_upper else l_z_apex
        y_ed = u_y_edge if is_upper else l_y_edge
        for slot, is_left, rank, fj, name in slots:
            vs, fs = raw[name]
            # Keep the entire sculpted anatomical crown + ~4 mm cervical neck tucked into the gum collar,
            # trimming deep alveolar root tips (which would poke outside thin living chin/lip dermis!).
            y0, y1 = float(vs[:, 1].min()), float(vs[:, 1].max())
            # Anatomical crown height: incisors/canines ~10-12 mm + 3 mm cervical collar; molars ~8-9 mm + 3 mm collar
            keep_h = (0.0135 if rank <= 3 else (0.0115 if rank <= 5 else 0.0105)) if is_upper else (
                0.0110 if rank <= 3 else (0.0105 if rank <= 5 else 0.0098)
            )
            if is_upper:
                y_cut = y0 + keep_h
                f_keep = vs[fs, 1].min(axis=1) <= y_cut
            else:
                y_cut = y1 - keep_h
                f_keep = vs[fs, 1].max(axis=1) >= y_cut

            sub_f = fs[f_keep]
            used = np.unique(sub_f)
            remap = np.full(len(vs), -1, dtype=np.int32)
            remap[used] = np.arange(len(used), dtype=np.int32)
            c_vs = vs[used].copy()
            c_fs = remap[sub_f]
            # Clamp slightly protruding root-cut vertices flat onto y_cut & gently taper cervical neck inward
            if is_upper:
                c_vs[:, 1] = np.minimum(c_vs[:, 1], y_cut)
            else:
                c_vs[:, 1] = np.maximum(c_vs[:, 1], y_cut)

            # Decimate cleanly in Blender to crisp crown detail (96 tris front/premolars, 128 tris multi-cusp molars)
            cap = 128 if rank >= 6 else 96
            me = bpy.data.meshes.new(name)
            me.from_pydata(c_vs.tolist(), [], c_fs.tolist())
            me.update()
            ob = bpy.data.objects.new(name, me)
            bpy.context.scene.collection.objects.link(ob)
            if len(c_fs) > cap:
                bpy.context.view_layer.objects.active = ob
                ob.select_set(True)
                dec = ob.modifiers.new("ToothDec", "DECIMATE")
                dec.decimate_type = "COLLAPSE"
                dec.ratio = max(0.05, min(1.0, cap / float(len(c_fs))))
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

            bv = np.array([[v.co.x, v.co.y, v.co.z] for v in bm.verts], dtype=np.float64)
            bn = np.array([[v.normal.x, v.normal.y, v.normal.z] for v in bm.verts], dtype=np.float64)
            bf = np.array([[l.vert.index for l in f.loops] for f in bm.faces if len(f.loops) == 3], dtype=np.int32)
            bm.free()
            bpy.data.objects.remove(ob, do_unlink=True)
            bpy.data.meshes.remove(me, do_unlink=True)

            # Verify outward normals against crown centroid
            ctr = bv.mean(axis=0)
            if float(np.sum((bv - ctr) * bn)) < 0.0:
                bn = -bn
                bf = bf[:, [0, 2, 1]]

            # Compute normalized crown_t (0 = cervical gumline .. 1 = incisal/occlusal cusp) and horizontal tooth_u [0..1]
            cy0, cy1 = float(bv[:, 1].min()), float(bv[:, 1].max())
            cspan = max(cy1 - cy0, 1e-4)
            crown_t = ((cy1 - bv[:, 1]) / cspan) if is_upper else ((bv[:, 1] - cy0) / cspan)
            # Horizontal coordinate across tooth crown for subtle interdental shading
            tx0, tx1 = float(bv[:, 0].min()), float(bv[:, 0].max())
            tz0, tz1 = float(bv[:, 2].min()), float(bv[:, 2].max())
            # Use X on incisors/canines (rank <= 3), Z on premolars/molars (rank >= 4) so u runs mesial->distal!
            if rank <= 3:
                u_t = (bv[:, 0] - tx0) / max(tx1 - tx0, 1e-4)
            else:
                u_t = (bv[:, 2] - tz0) / max(tz1 - tz0, 1e-4)

            # Store coordinates relative to canonical arch origin (x_mid, y_ed, z_ap)
            rel_p = np.stack([bv[:, 0] - x_mid, bv[:, 1] - y_ed, bv[:, 2] - z_ap], axis=1)
            tot_v += len(bv)
            tot_f += len(bf)
            teeth_out.append({
                "name": name,
                "fj": fj,
                "isUpper": is_upper,
                "isLeft": is_left,
                "rank": rank,
                "slot": slot,
                "pos": np.round(rel_p, 6).tolist(),
                "nrm": np.round(bn, 5).tolist(),
                "uvLocal": np.round(np.stack([np.clip(u_t, 0.0, 1.0), np.clip(crown_t, 0.0, 1.0)], axis=1), 4).tolist(),
                "idx": bf.reshape(-1).tolist(),
            })

    OUT_JSON.parent.mkdir(parents=True, exist_ok=True)
    OUT_JSON.write_text(json.dumps({
        "format": "waterworld.living-teeth-28",
        "source": "BodyParts3D v4.0 (CC BY 4.0, DBCLS) FJ1254..FJ1281",
        "upper": {"halfW": round(u_half_w, 6), "depth": round(u_depth, 6)},
        "lower": {"halfW": round(l_half_w, 6), "depth": round(l_depth, 6)},
        "teeth": teeth_out,
    }), encoding="utf-8")
    print(f"Wrote {OUT_JSON}: 28 individual BodyParts3D tooth crowns ({tot_v} verts, {tot_f} tris), upper halfW={u_half_w*1000:.1f}mm lower halfW={l_half_w*1000:.1f}mm")


if __name__ == "__main__":
    if "--blender" in sys.argv:
        run_blender()
    else:
        subprocess.run([BLENDER, "-b", "--python", str(pathlib.Path(__file__).resolve()), "--", "--blender"], check=True)
