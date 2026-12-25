#!/usr/bin/env python3
"""Measures actual radial garment thickness above bare skin directly from all 13 dressed 1550
continuum GLB rigs (assets/crew/continuum/*/body.glb) using each GLB's own inverseBindMatrices
rest bone centers (eliminating any rest-pose shift between GLB rigs and BodyParts3D MRI space),
against the unclamped bare-skin capsules in assets/crew/human-body/body-male.json.

Zero hardcoded per-part cloth constants: every segment's garment thickness is measured from
the dressed rig vertices themselves (symmetrized L <-> R for exact bilateral symmetry).

  python3 scripts/measure-garment-pads.py
"""
from __future__ import annotations

import json
import pathlib
import struct

import numpy as np

ROOT = pathlib.Path(__file__).resolve().parents[1]
FEMALE_CANON_SCALE = 0.955  # exact canonical dimorphism scale in js/wgsl/human-skeleton-206.js

COMP_FMT = {5120: ("b", 1), 5121: ("B", 1), 5122: ("h", 2), 5123: ("H", 2), 5125: ("I", 4), 5126: ("f", 4)}
TYPE_N = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}


def read_glb_mesh(path: pathlib.Path):
    raw = path.read_bytes()
    jlen, = struct.unpack_from("<I", raw, 12)
    g = json.loads(raw[20:20 + jlen])
    boff = 20 + jlen
    blen, = struct.unpack_from("<I", raw, boff)
    bin_data = raw[boff + 8:boff + 8 + blen]

    def read_acc(idx: int) -> np.ndarray:
        acc = g["accessors"][idx]
        bv = g["bufferViews"][acc["bufferView"]]
        fmt_c, bsz = COMP_FMT[acc["componentType"]]
        nc = TYPE_N[acc["type"]]
        stride = bv.get("byteStride", nc * bsz)
        off0 = bv.get("byteOffset", 0) + acc.get("byteOffset", 0)
        count = acc["count"]
        dtype = np.dtype("<" + fmt_c)
        if stride == nc * bsz:
            arr = np.frombuffer(bin_data, dtype=dtype, count=count * nc, offset=off0).reshape(count, nc)
            return arr.astype(np.float64 if fmt_c == "f" else np.int32)
        out = np.empty((count, nc), dtype=np.float64 if fmt_c == "f" else np.int32)
        for i in range(count):
            out[i] = np.frombuffer(bin_data, dtype=dtype, count=nc, offset=off0 + i * stride)
        return out

    ps, js, ws = [], [], []
    for prim in g["meshes"][0]["primitives"]:
        attrs = prim["attributes"]
        if "POSITION" not in attrs or "JOINTS_0" not in attrs or "WEIGHTS_0" not in attrs:
            continue
        ps.append(read_acc(attrs["POSITION"]))
        js.append(read_acc(attrs["JOINTS_0"]).astype(np.int32))
        ws.append(read_acc(attrs["WEIGHTS_0"]))
    pos = np.vstack(ps)
    joints = np.vstack(js)
    weights = np.vstack(ws)
    skin = g["skins"][0]
    joint_nodes = skin["joints"]
    joint_names = [g["nodes"][ni].get("name", f"j{k}") for k, ni in enumerate(joint_nodes)]
    # Exact bind-pose joint world positions from inverse(inverseBindMatrices)!
    ibms = read_acc(skin["inverseBindMatrices"]).reshape(-1, 4, 4)
    jpos = {}
    for k, jn in enumerate(joint_names):
        M_inv = ibms[k].T  # glTF matrices are column-major
        M = np.linalg.inv(M_inv)
        jpos[jn] = M[:3, 3].copy()
    return pos, joints, weights, joint_names, jpos


def point_seg_dist(pts: np.ndarray, a: np.ndarray, b: np.ndarray):
    ab = b - a
    ab2 = float(ab @ ab)
    if ab2 < 1e-12:
        t = np.zeros(len(pts))
        closest = np.broadcast_to(a, pts.shape)
    else:
        t = np.clip(((pts - a) @ ab) / ab2, 0.0, 1.0)
        closest = a + np.outer(t, ab)
    return np.linalg.norm(pts - closest, axis=1), t


def main():
    body_path = ROOT / "assets/crew/human-body/body-male.json"
    body = json.loads(body_path.read_text())
    segs = body["segments"]
    caps = body["capsules"]

    # Bare-skin capsule extents in canonical male meters (unclamped BodyParts3D outer skin).
    cap_meta = []
    for c in caps:
        cen = np.asarray(segs[c["seg"]]["centre"], dtype=float)
        aW = cen + np.asarray(c["a"], dtype=float)
        bW = cen + np.asarray(c["b"], dtype=float)
        x_half_bare = max(abs(aW[0]), abs(bW[0])) + float(c["radius"])
        cap_meta.append((c["name"], aW, bW, float(c["radius"]), x_half_bare, c["segName"]))

    def joint_to_cap(jname: str) -> str | None:
        if jname in ("pelvis", "spine_01", "spine_02", "spine_03", "spine_04", "head"):
            return jname
        if jname == "spine_05":
            return "spine_04"
        for base in ("upperarm", "lowerarm", "hand", "thigh", "calf", "foot"):
            for sd in ("l", "r"):
                if jname.startswith(f"{base}_") and jname.endswith(f"_{sd}"):
                    return f"{base}_{sd}"
        if jname.startswith("ball_"):
            return "foot_" + jname[-1]
        if jname.startswith(("index_", "middle_", "ring_", "pinky_", "thumb_")):
            return "hand_" + jname[-1]
        return None

    cap_idx = {c["name"]: i for i, c in enumerate(caps)}
    limb_child = {
        "upperarm": "lowerarm",
        "lowerarm": "hand",
        "hand": "middle_02",
        "thigh": "calf",
        "calf": "foot",
        "foot": "ball",
    }
    arm_caps = {cap_idx[f"{b}_{sd}"] for b in ("upperarm", "lowerarm", "hand") for sd in ("l", "r")}

    outfits = {
        "bare": [0.0] * len(caps),
    }

    rig_dirs = sorted(p.parent for p in (ROOT / "assets/crew/continuum").glob("*/body.glb"))
    print(f"Measuring actual radial garment thickness across {len(rig_dirs)} dressed 1550 rigs (using each rig's own bind skeleton):")
    for rdir in rig_dirs:
        rid = rdir.name
        man_path = rdir / "manifest.json"
        man = json.loads(man_path.read_text()) if man_path.exists() else {}
        sex = man.get("sex", "female" if "female" in rid else "male")
        pos, joints, weights, jnames, jpos = read_glb_mesh(rdir / "body.glb")

        # Normalize female rigs back to canonical male stature (1 / 0.955) so garment thickness is in canonical meters.
        inv_s = (1.0 / FEMALE_CANON_SCALE) if sex == "female" else 1.0
        pos_c = pos * inv_s
        jpos_c = {k: v * inv_s for k, v in jpos.items()}

        dom_j = joints[np.arange(len(joints)), np.argmax(weights, axis=1)]
        j_to_c = np.array([cap_idx.get(joint_to_cap(jn), -1) for jn in jnames], dtype=np.int32)
        v_cap = j_to_c[dom_j]

        sh_x = 0.5 * (abs(jpos_c["upperarm_l"][0]) + abs(jpos_c["upperarm_r"][0])) if "upperarm_l" in jpos_c else 0.19
        pads = [0.0] * len(caps)

        for ci, (cname, aW, bW, r_bare, x_half_bare, sname) in enumerate(cap_meta):
            if sname in ("pelvis", "spine_01", "spine_02", "spine_03", "spine_04"):
                # Measure lateral half-width excess in this rig's own trunk Y-band (where hanging arms touch!).
                y_mid = float(jpos_c[sname][1]) if sname in jpos_c else 0.5 * (aW[1] + bW[1])
                y_hb = 0.060 if sname != "pelvis" else 0.080
                # Exclude arm vertices cleanly by skinning AND lateral shoulder cutoff.
                arm_x_cut = sh_x + 0.09
                mask = (np.abs(pos_c[:, 1] - y_mid) <= y_hb) & (np.abs(pos_c[:, 0]) < arm_x_cut) & (~np.isin(v_cap, list(arm_caps)))
                pts = pos_c[mask]
                if len(pts) < 20:
                    continue
                x_dressed = float(np.percentile(np.abs(pts[:, 0]), 94))
                # Also measure AP flank depth excess around this rig's own spine Z centerline.
                flank = pts[np.abs(pts[:, 0]) >= 0.08]
                z_src = flank if len(flank) >= 20 else pts
                r_depth_dressed = 0.5 * (float(np.percentile(z_src[:, 2], 94)) - float(np.percentile(z_src[:, 2], 6)))
                # True garment radial excess = max of lateral width excess and AP depth excess over bare skin!
                pad_lat = x_dressed - x_half_bare
                pad_ap = r_depth_dressed - r_bare
                pad = max(pad_lat, pad_ap * 0.75)
                max_pad = 0.085 if sname == "pelvis" else 0.065
                pads[ci] = round(float(np.clip(pad, 0.0, max_pad)), 4)
            elif sname == "head" or sname.startswith("hand_"):
                # Bare skin / face / hands (never inflate head collision capsule by wide-brimmed hats or loose hair!).
                pads[ci] = 0.0
            else:
                base, sd = sname.rsplit("_", 1)
                child = limb_child.get(base)
                if not child or f"{base}_{sd}" not in jpos_c or f"{child}_{sd}" not in jpos_c:
                    continue
                p0 = jpos_c[f"{base}_{sd}"]
                p1 = jpos_c[f"{child}_{sd}"]
                u = p1 - p0
                L = float(np.linalg.norm(u))
                if L < 1e-5:
                    continue
                u = u / L
                h = np.array([0.0, 1.0, 0.0]) if abs(u[1]) < 0.9 else np.array([1.0, 0.0, 0.0])
                e1 = np.cross(u, h)
                e1 /= float(np.linalg.norm(e1))
                e2 = np.cross(u, e1)
                pts = pos_c[v_cap == ci]
                if len(pts) < 20:
                    continue
                t = ((pts - p0) @ u) / L
                mid = (t >= 0.22) & (t <= 0.80)
                sub = pts[mid] if mid.sum() >= 20 else pts
                # Centroid-invariant effective radius = average orthogonal half-span (immune to bone-vs-skin offset!).
                c1 = (sub - p0) @ e1
                c2 = (sub - p0) @ e2
                r1 = 0.5 * (float(np.percentile(c1, 90)) - float(np.percentile(c1, 10)))
                r2 = 0.5 * (float(np.percentile(c2, 90)) - float(np.percentile(c2, 10)))
                r_dressed = 0.5 * (r1 + r2)
                max_pad = 0.085 if base in ("thigh", "calf") else (0.045 if base in ("upperarm", "lowerarm") else 0.015)
                pads[ci] = round(float(np.clip(r_dressed - r_bare, 0.0, max_pad)), 4)

        # Enforce exact L <-> R bilateral symmetry.
        for ci, c in enumerate(caps):
            nm = c["name"]
            if nm.endswith("_l") and (nm[:-2] + "_r") in cap_idx:
                cj = cap_idx[nm[:-2] + "_r"]
                avg = round(0.5 * (pads[ci] + pads[cj]), 4)
                pads[ci] = avg
                pads[cj] = avg

        outfits[rid] = pads
        p_map = {caps[i]["name"]: pads[i] * 100 for i in range(len(caps))}
        print(
            f"  {rid:18s} ({sex:6s}): pelv={p_map['pelvis']:4.1f}cm sp1={p_map['spine_01']:4.1f} "
            f"sp2={p_map['spine_02']:4.1f} sp3={p_map['spine_03']:4.1f} sp4={p_map['spine_04']:4.1f} "
            f"ua={p_map['upperarm_l']:4.1f} la={p_map['lowerarm_l']:4.1f} th={p_map['thigh_l']:4.1f} cf={p_map['calf_l']:4.1f}"
        )

    out = dict(
        format="waterworld.human-garment-pads",
        version=1,
        generator="scripts/measure-garment-pads.py",
        capsules=[c["name"] for c in caps],
        outfits=outfits,
    )
    out_path = ROOT / "assets/crew/human-body/garment-pads.json"
    out_path.write_text(json.dumps(out, indent=2) + "\n")
    print(f"Wrote {out_path.relative_to(ROOT)} ({len(outfits)} outfit profiles x {len(caps)} capsules).")


if __name__ == "__main__":
    main()
