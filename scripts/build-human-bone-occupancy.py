#!/usr/bin/env python3
"""Solid bone, per body segment, as a 3 mm signed-distance grid in the rest frame, for auditing muscle paths against bone.

Every BodyParts3D bone of the skeleton is voxelised (surface plus interior) where it stands in the game rest pose and
merged into the grid of the segment it belongs to. scripts/audit-human-muscle-paths.mjs moves these grids with the
body and tests where muscle lines pass through them.

  python3 scripts/build-human-bone-occupancy.py   ->  assets/crew/human-body/bone-occupancy-male.{json,bin}
"""
from __future__ import annotations
import json
import sys
import pathlib
import numpy as np
import trimesh
from scipy.ndimage import distance_transform_edt, gaussian_filter

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from bodyparts3d_frame import ROOT, Frame  # noqa: E402

PITCH = 0.003
UNIT = 0.00005
PAD = 24   # cells of margin round each segment's bone, so distance outside it is known to 72 mm


def main():
    fr = Frame(physics=True)
    body = json.loads((ROOT / "assets/crew/human-body/body-male.json").read_text())
    seg_of = {b: si for si, s in enumerate(body["segments"]) for b in s["bones"]}
    cells = {}
    for b in fr.bones:
        # The kneecap is left out: it lies inside the quadriceps tendon, which must pass through where it is.
        if b["index"] >= 202 or b["id"] not in seg_of or b["id"].startswith("patella"):
            continue
        v, f = fr.bone_ww(b["id"])
        mesh = trimesh.Trimesh(vertices=v, faces=f, process=False)
        vox = mesh.voxelized(PITCH).fill()
        pts = vox.points
        cells.setdefault(seg_of[b["id"]], []).append(np.round(pts / PITCH).astype(np.int32))
    blob, index = bytearray(), []
    for si, s in enumerate(body["segments"]):
        if si not in cells:
            index.append(None); continue
        ijk = np.unique(np.concatenate(cells[si]), axis=0)
        lo, hi = ijk.min(axis=0) - PAD, ijk.max(axis=0) + PAD
        dims = (hi - lo + 1)
        grid = np.zeros(dims, dtype=bool)
        grid[tuple((ijk - lo).T)] = True
        # Signed distance to the bone surface, negative inside (depth), in units of 0.05 mm. The distance from the
        # voxels is smoothed over one cell so the surface a tendon slides on has no voxel staircase in it.
        sd = gaussian_filter((distance_transform_edt(~grid) - distance_transform_edt(grid)) * PITCH, 1.0)
        q = np.clip(np.round(sd / UNIT), -32000, 32000).astype('<i2')
        index.append(dict(segment=s["name"], origin=[int(x) for x in lo], dims=[int(x) for x in dims], offset=len(blob) // 2, bytes=int(q.size), cells=int(len(ijk))))
        blob += q.tobytes()
    # The rib cage is a closed wall (ribs joined by the intercostal muscles and membranes), not a row of bars a
    # muscle could slip between. For each segment that carries ribs, the solid they enclose with their vertebrae and
    # sternum (their convex hull) is stored as a second grid, which the route solver uses for the muscles that pass
    # over the chest to the shoulder blade and arm.
    cages = 0
    for si, s in enumerate(body["segments"]):
        if index[si] is None or sum(1 for b in s["bones"] if b.startswith("costa")) < 2:
            continue
        v = np.concatenate([fr.bone_ww(b)[0] for b in s["bones"]])
        hull = trimesh.Trimesh(vertices=v, process=False).convex_hull
        ijk = np.unique(np.round(hull.voxelized(PITCH).fill().points / PITCH).astype(np.int32), axis=0)
        lo, hi = ijk.min(axis=0) - PAD, ijk.max(axis=0) + PAD
        dims = (hi - lo + 1)
        grid = np.zeros(dims, dtype=bool); grid[tuple((ijk - lo).T)] = True
        sd = gaussian_filter((distance_transform_edt(~grid) - distance_transform_edt(grid)) * PITCH, 1.0)
        q = np.clip(np.round(sd / UNIT), -32000, 32000).astype('<i2')
        index[si]["cage"] = dict(origin=[int(x) for x in lo], dims=[int(x) for x in dims], offset=len(blob) // 2, bytes=int(q.size))
        blob += q.tobytes(); cages += 1
    print(f"rib cage solids for {cages} segments")
    out = ROOT / "assets/crew/human-body/bone-occupancy-male"
    out.with_suffix(".bin").write_bytes(bytes(blob))
    out.with_suffix(".json").write_text(json.dumps(dict(pitch=PITCH, unit=UNIT, frame="game rest pose, metres; cell (i, j, k) is centred at (i, j, k) * pitch; int16 signed distance to the bone surface in units of `unit` metres, negative inside; offset and bytes count values", segments=index)))
    total = sum(x["cells"] for x in index if x) * PITCH ** 3
    print(f"bone occupancy: {sum(1 for x in index if x)} segments, {total * 1000:.2f} L of bone at {PITCH * 1000:.0f} mm -> {out}.bin ({len(blob) / 1e6:.1f} MB)")


if __name__ == "__main__":
    main()
