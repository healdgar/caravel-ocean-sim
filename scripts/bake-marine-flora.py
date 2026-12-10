#!/usr/bin/env python3
# Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
"""Grow all 16 underwater marine flora prototypes (8 species x 2 genetic seeds)
directly from Forestmodeler's `gardenplans.marine` engine and export Waterworld
Y-up binary meshes (.mfl) for `scripts/prepare-marine-flora.mjs`.

Run with Forestmodeler's Python environment:
  uv run --directory /Users/alexwall/dev/forestmodeler python \
    /Users/alexwall/dev/waterworld/scripts/bake-marine-flora.py \
    --out /tmp/waterworld-marine-flora
"""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import struct
import sys

import numpy as np

FORESTMODELER = Path("/Users/alexwall/dev/forestmodeler")
MFL_MAGIC = 0x4D464C31  # "MFL1"
MFL_VERSION = 1

# Canonical 16 prototypes: 8 species x 2 distinct genetic seeds (indices 0..15)
# Layer index = proto_idx // 2 matches MARINE_SPECIES_ORDER in nano-banana-marine-pbr.py!
MARINE_PROTOTYPES: tuple[tuple[str, str, int, float, float], ...] = (
    # (proto_name, species_key, seed, growth_depth_m, growth_current_ms)
    ("staghorn-a", "staghorn_coral", 42, 5.0, 0.25),
    ("staghorn-b", "staghorn_coral", 137, 6.0, 0.30),
    ("table-a", "table_coral", 42, 5.5, 0.25),
    ("table-b", "table_coral", 137, 7.0, 0.20),
    ("brain-a", "brain_coral", 42, 5.0, 0.20),
    ("brain-b", "brain_coral", 137, 6.5, 0.20),
    ("seafan-a", "sea_fan", 42, 6.5, 0.40),
    ("seafan-b", "sea_fan", 137, 8.0, 0.35),
    ("kelp-a", "giant_kelp", 42, 8.5, 0.35),
    ("kelp-b", "giant_kelp", 137, 9.5, 0.45),
    ("oarweed-a", "bull_oarweed", 42, 4.5, 0.50),
    ("oarweed-b", "bull_oarweed", 137, 5.5, 0.55),
    ("wrack-a", "bladderwrack", 42, 2.2, 0.45),
    ("wrack-b", "bladderwrack", 137, 2.6, 0.50),
    ("seagrass-a", "turtle_seagrass", 42, 3.0, 0.35),
    ("seagrass-b", "turtle_seagrass", 137, 3.5, 0.45),
    ("knotted-a", "knotted_wrack", 42, 1.8, 0.55),
    ("knotted-b", "knotted_wrack", 137, 2.2, 0.60),
)

SPECIES_LAYER = {
    "staghorn_coral": 0,
    "table_coral": 1,
    "brain_coral": 2,
    "sea_fan": 3,
    "giant_kelp": 4,
    "bull_oarweed": 5,
    "bladderwrack": 6,
    "turtle_seagrass": 7,
    "knotted_wrack": 8,
}


def fm_to_ww(pts: np.ndarray) -> np.ndarray:
    """Right-handed rotation from Forestmodeler Z-up (x, y, z) to Waterworld Y-up (x, z, -y)."""
    out = np.empty_like(pts, dtype=np.float32)
    out[:, 0] = pts[:, 0]
    out[:, 1] = pts[:, 2]
    out[:, 2] = -pts[:, 1]
    return out


def main() -> None:
    ap = argparse.ArgumentParser(description="Grow Forestmodeler marine flora prototypes for Waterworld.")
    ap.add_argument("--forestmodeler", type=Path, default=FORESTMODELER)
    ap.add_argument("--out", type=Path, default=Path("/tmp/waterworld-marine-flora"))
    args = ap.parse_args()

    fm = args.forestmodeler.resolve()
    sys.path.insert(0, str(fm))
    from gardenplans.blade import STIFFNESS_CAP
    from gardenplans.marine import grow_marine
    from gardenplans.plan import MARINE_FLORA

    out_dir = args.out.resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    summary = []

    for idx, (proto_name, sp_key, seed, depth_m, current_ms) in enumerate(MARINE_PROTOTYPES):
        plan = MARINE_FLORA[sp_key](seed)
        m = plan.marine
        mesh = grow_marine(plan, depth_m=depth_m, current_ms=current_ms, current_azimuth=0.0, seed=seed)

        pos = fm_to_ww(mesh.positions)
        nrm = fm_to_ww(mesh.normals)
        # Re-normalize after rotation
        nl = np.linalg.norm(nrm, axis=1, keepdims=True)
        nrm = np.where(nl > 1e-6, nrm / np.maximum(nl, 1e-6), np.array([[0.0, 1.0, 0.0]], dtype=np.float32)).astype(np.float32)

        # Ground anchor cleanly at Y = 0 (keep slight root embed <= 2 cm intact)
        y_min = float(pos[:, 1].min())
        if y_min > 0.0:
            pos[:, 1] -= y_min
        y_max = float(pos[:, 1].max())
        xz_rad = float(np.sqrt(np.max(pos[:, 0] ** 2 + pos[:, 2] ** 2)))

        # Compute physical normalized sway weight [0..1] per vertex from along & physical stiffness
        is_rigid = bool(float(mesh.stiffness.min()) >= STIFFNESS_CAP * 0.99)
        if is_rigid:
            sway_w = np.zeros(mesh.vertex_count, dtype=np.float32)
        else:
            # Smoothly zero at holdfast (organ_id == 0 or Y <= 0.04), rising quadratically with along & flexibility
            flex_fac = np.clip(1.0 / np.sqrt(np.maximum(mesh.stiffness, 0.08)), 0.08, 1.0)
            y_pin = np.clip((pos[:, 1] - 0.02) / max(0.18, y_max * 0.20), 0.0, 1.0)
            sway_w = np.where(mesh.organ_id == 0, 0.0, (mesh.along ** 1.35) * flex_fac * y_pin).astype(np.float32)
            sway_w = np.clip(sway_w, 0.0, 1.0)

        # Binary .mfl format:
        #   header: magic(u32), version(u32), vCount(u32), tCount(u32), layer(u32), flags(u32)
        #   streams: pos(V*3 f32), nrm(V*3 f32), uv(V*2 f32), col(V*3 f32), along(V f32), sway(V f32), organ(V u8 pad4), tris(T*3 u32)
        flags = 1 if is_rigid else 0
        layer = SPECIES_LAYER[sp_key]
        mfl_path = out_dir / f"{proto_name}.mfl"
        with mfl_path.open("wb") as f:
            f.write(struct.pack("<6I", MFL_MAGIC, MFL_VERSION, mesh.vertex_count, mesh.triangle_count, layer, flags))
            f.write(np.ascontiguousarray(pos, dtype="<f4").tobytes())
            f.write(np.ascontiguousarray(nrm, dtype="<f4").tobytes())
            f.write(np.ascontiguousarray(mesh.uvs, dtype="<f4").tobytes())
            f.write(np.ascontiguousarray(mesh.colours, dtype="<f4").tobytes())
            f.write(np.ascontiguousarray(mesh.along, dtype="<f4").tobytes())
            f.write(np.ascontiguousarray(sway_w, dtype="<f4").tobytes())
            org_bytes = np.ascontiguousarray(mesh.organ_id, dtype=np.uint8).tobytes()
            pad = (-len(org_bytes)) & 3
            f.write(org_bytes + b"\x00" * pad)
            f.write(np.ascontiguousarray(mesh.triangles, dtype="<u4").tobytes())

        rec = {
            "id": idx,
            "name": proto_name,
            "species": sp_key,
            "speciesName": plan.name,
            "layer": layer,
            "isRigid": is_rigid,
            "vertices": mesh.vertex_count,
            "triangles": mesh.triangle_count,
            "height": round(y_max, 4),
            "span": round(xz_rad * 2.0, 4),
            "translucency": float(m.translucency),
            "minDepthM": float(m.min_depth_m),
            "maxDepthM": float(m.max_depth_m),
            "substrateRock": float(m.substrate_rock),
            "swayScale": 0.0 if is_rigid else round(float(m.current_reconfig) * min(1.0, y_max * 0.45 + 0.25), 4),
            "meanColour": [round(float(c), 4) for c in mesh.colours.mean(axis=0)],
            "file": mfl_path.name,
        }
        summary.append(rec)
        print(f"  [{idx:2d}] {proto_name:12s} ({sp_key:15s})  V={mesh.vertex_count:5d}  T={mesh.triangle_count:5d}  H={y_max:.2f}m  span={xz_rad*2:.2f}m  rigid={is_rigid}", flush=True)

    (out_dir / "index.json").write_text(json.dumps({"format": "forestmodeler.marine-prototypes", "version": 1, "prototypes": summary}, indent=2) + "\n")
    print(f"wrote {len(summary)} marine flora prototypes -> {out_dir}", flush=True)


if __name__ == "__main__":
    main()
