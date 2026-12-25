#!/usr/bin/env python3
# Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
"""Bakes the subtropical pack's Ceiba pentandra directly from forestmodeler's genomic ColonizingGrower.

Run from the repository root with forestmodeler's Python environment:

    /Users/alexwall/dev/forestmodeler/.venv/bin/python scripts/bake-forest-ceiba.py \
        --forestmodeler /Users/alexwall/dev/forestmodeler

Grows Ceiba pentandra (seed=101, 60 yr, latitude=19.0 deg) inside a lockstep competitive tropical
sub-canopy stand sharing SiteShadowGrid + SiteSoilField so neighbor shade naturally self-prunes
the emergent tree's lower fluted buttressed columnar bole while its upper crown spreads wide into
a flat-topped umbrella above the sub-canopy. Meshes hero wood with shoot_meshes under every leaf,
native_tree_render.blade_meshes, Beer-Lambert own-canopy exposure, and far dome, then updates only
prototype id=2 ('ceiba') in assets/forest-scenery/subtropical/{vertices.bin.gz,indices.bin.gz,manifest.json},
preserving royal_palm (0), palm (1), and mangrove (3) verbatim.

After running, rebuild derived continuum/trunk/grove assets:
    node scripts/prepare-forest-continuum.mjs subtropical
    node scripts/prepare-forest-trunks.mjs
    node scripts/prepare-forest-stands.mjs subtropical
"""
import argparse
import dataclasses
import gzip
import hashlib
import importlib.util
import json
import math
import pathlib
import subprocess
import sys
import time
import numpy as np


STRIDE = 14


def sha256_bytes(raw: bytes) -> str:
    return hashlib.sha256(raw).hexdigest()


def build_shoot_meshes(organs, plan, skeleton, Mesh, tess):
    """Build real bark shoot tubes directly under every leaf placed by forestmodeler's organs.place_leaves."""
    import gardenplans.organs as organs_module
    from gardenplans.phenology import PEAK_SEASON, foliage_fraction

    m = len(organs.position)
    if not m:
        return None
    cluster = float(getattr(skeleton, 'cluster', 1.0))
    per_point = max(int(getattr(plan, 'leaf_cluster', 1)), 1)
    reach = float(organs_module.SHOOT_VOLUME_REACH) * float(plan.twig_spacing) * float(np.cbrt(max(cluster, 1.0)))
    per_shoot = max(int(round(plan.leaves_per_metre * reach / per_point)), 1)
    paired = 1
    if per_point > 1 or reach <= 1e-6:
        return None
    spacing = reach / per_shoot
    gap = paired * spacing
    out = float(foliage_fraction(plan, PEAK_SEASON))
    petiole = np.array([a.petiole * a.length for a in plan.leaves])[organs.archetype] * (organs.scale.astype(np.float64) / out)
    foot = organs.position.astype(np.float64) - organs.normal.astype(np.float64) * petiole[:, None]

    node = np.asarray(organs.node_index, np.int64)
    order = np.argsort(node, kind='stable')
    fresh = np.r_[True, node[order][1:] != node[order][:-1]]
    heads = np.flatnonzero(fresh)
    within = np.arange(m) - np.repeat(heads, np.diff(np.r_[heads, m]))
    shoot, along = np.empty(m, np.int64), np.empty(m, np.int64)
    shoot[order] = np.cumsum(fresh | (within % per_shoot == 0)) - 1
    along[order] = within % per_shoot

    G = int(shoot.max()) + 1
    count = np.bincount(shoot, minlength=G)
    first, last = np.empty(G, np.int64), np.empty(G, np.int64)
    first[shoot[along == 0]] = np.flatnonzero(along == 0)
    final = along == count[shoot] - 1
    last[shoot[final]] = np.flatnonzero(final)

    direction = foot[last] - foot[first]
    many = count > paired
    d_norm = np.linalg.norm(direction[many], axis=1, keepdims=True)
    direction[many] /= np.maximum(d_norm, 1e-12)
    base = foot[first] - direction * (0.5 * gap)

    nodes = skeleton.nodes
    lone = np.flatnonzero(~many)
    if len(lone):
        n = node[first[lone]]
        parent = np.asarray(nodes.parent)[n]
        b = np.asarray(nodes.position, np.float64)[n]
        a = np.where((parent >= 0)[:, None], np.asarray(nodes.position, np.float64)[np.maximum(parent, 0)], b)
        d, w = b - a, a - foot[first[lone]]
        dd, wd, ww = (d * d).sum(1), (w * d).sum(1), (w * w).sum(1)
        disc = wd * wd - dd * (ww - (0.5 * gap) ** 2)
        root = np.sqrt(np.maximum(disc, 0.0))
        safe = np.maximum(dd, 1e-18)
        t_near, t_far = (-wd - root) / safe, (-wd + root) / safe
        t = np.where((disc >= 0) & (t_near >= 0) & (t_near <= 1), t_near,
                     np.where((disc >= 0) & (t_far >= 0) & (t_far <= 1), t_far, np.clip(-wd / safe, 0.0, 1.0)))
        base[lone] = a + d * t[:, None]
        toward = foot[first[lone]] - base[lone]
        direction[lone] = toward / np.maximum(np.linalg.norm(toward, axis=1, keepdims=True), 1e-12)

    strung = base[shoot] + direction[shoot] * ((along // paired + 0.5) * gap)[:, None]
    astray = np.linalg.norm(strung - foot, axis=1)
    if len(astray) and astray.max() > 2e-2:
        print(f'  note: max shoot-foot residual = {astray.max() * 1000:.1f} mm', flush=True)
    length = ((count - 1) // paired + 1) * gap
    tip = base + direction * length[:, None]

    r0 = float(plan.tip_radius)
    r1 = 0.5 * r0
    deepest = max(int(axis.order) for axis in skeleton.axes)
    S = int(tess.radial_for(deepest, r0))
    ref = np.where((np.abs(direction[:, 2]) > 0.9)[:, None], [[1.0, 0.0, 0.0]], [[0.0, 0.0, 1.0]])
    e1 = np.cross(direction, ref)
    e1 /= np.maximum(np.linalg.norm(e1, axis=1, keepdims=True), 1e-12)
    e2 = np.cross(direction, e1)
    phi = 2.0 * np.pi * np.arange(S + 1) / S
    around = np.cos(phi)[None, :, None] * e1[:, None, :] + np.sin(phi)[None, :, None] * e2[:, None, :]
    lean = ((r0 - r1) / length)[:, None, None] * direction[:, None, :]
    side_normal = around + lean
    side_normal /= np.maximum(np.linalg.norm(side_normal, axis=2, keepdims=True), 1e-12)
    V = 2 * (S + 1) + 2
    position = np.empty((G, V, 3))
    normal = np.empty((G, V, 3))
    uv = np.zeros((G, V, 2))
    position[:, :S + 1] = base[:, None, :] + around * r0
    position[:, S + 1:2 * S + 2] = tip[:, None, :] + around * r1
    position[:, 2 * S + 2] = base
    position[:, 2 * S + 3] = tip + direction * r1
    normal[:, :S + 1] = side_normal
    normal[:, S + 1:2 * S + 2] = side_normal
    normal[:, 2 * S + 2] = -direction
    normal[:, 2 * S + 3] = direction
    uv[:, :2 * S + 2, 0] = np.tile(phi / (2.0 * np.pi) * tess.u_repeats_for(r0), 2)[None, :]
    uv[:, S + 1:2 * S + 2, 1] = (length * tess.v_scale)[:, None]
    uv[:, 2 * S + 3, 1] = length * tess.v_scale
    i = np.arange(S)
    faces = np.concatenate([
        np.stack([i, i + 1, S + 1 + i], 1), np.stack([i + 1, S + 2 + i, S + 1 + i], 1),
        np.stack([np.full(S, 2 * S + 2), i + 1, i], 1), np.stack([S + 1 + i, S + 2 + i, np.full(S, 2 * S + 3)], 1),
    ])
    F = len(faces)
    print(f'  {G:,} shoots of {m:,} leaves, {per_shoot}/shoot, {S} sides: {G * F:,} tris', flush=True)
    return Mesh(
        position.reshape(-1, 3).astype(np.float32), normal.reshape(-1, 3).astype(np.float32), uv.reshape(-1, 2).astype(np.float32),
        (faces[None] + V * np.arange(G)[:, None, None]).reshape(-1, 3).astype(np.int32),
        np.full(G * F, min(deepest + 1, 255), np.uint8), np.zeros(G * F, np.uint8),
    )


def grow_emergent_ceiba(source_dir: pathlib.Path, seed: int, age: int, resolution: float, latitude: float):
    """Grow Ceiba pentandra emerging above a lower tropical coastal sub-canopy sharing SiteShadowGrid."""
    from gardenplans import tiered_forest as tf
    from gardenplans.grow_colonize import ColonizingGrower
    from gardenplans.light import Environment
    from gardenplans.plan import SPECIES, median_individual
    from gardenplans.scenery import _measure_grown
    from gardenplans.site_fields import SiteShadowGrid
    from gardenplans.sky import SkyModel

    t0 = time.perf_counter()
    sky = SkyModel(latitude=latitude)
    shared_shadow = SiteShadowGrid()
    shared_claims = {}

    # Central emergent Ceiba surrounded by 4 lower-stature coastal sub-canopy neighbors (mangroves,
    # ~6-7 m tall, at r = 6.8 m) shading the Ceiba's lower 0-5 m juvenile bole while leaving
    # y > 7 m in full unobstructed tropical sky so the emergent umbrella spreads wide and flat.
    ring_r = 6.8
    neighbor_specs = []
    for k in range(4):
        ang = math.radians(35.0 + k * 90.0)
        neighbor_specs.append((f'nb_{k}', 'mangrove', 500 + k * 37, age, (ring_r * math.cos(ang), ring_r * math.sin(ang))))

    ceiba_plan = dataclasses.replace(
        median_individual(SPECIES['ceiba']) if seed == 0 else SPECIES['ceiba'](seed),
        growth_cycles=age,
        background_mortality=0.0,
        senescent_mortality=0.0,
    )
    k_ext = float(ceiba_plan.light_extinction)

    entries = []
    c_env = Environment(extinction=k_ext, sky=sky)
    c_env.shadow = shared_shadow
    c_env.claims = shared_claims
    c_grower = ColonizingGrower(
        ceiba_plan,
        c_env,
        checkpoints=(float(age),),
        steps_per_cycle=2,
        resolution=resolution,
        origin=(0.0, 0.0),
        share_light=True,
    )
    entries.append(('ceiba', ceiba_plan, c_grower, c_grower.steps()))

    for tag, sp, nseed, nage, pos in neighbor_specs:
        nplan = dataclasses.replace(
            SPECIES[sp](nseed),
            growth_cycles=nage,
            background_mortality=0.0,
            senescent_mortality=0.0,
        )
        nenv = Environment(extinction=k_ext, sky=sky)
        nenv.shadow = shared_shadow
        nenv.claims = shared_claims
        ng = ColonizingGrower(
            nplan,
            nenv,
            checkpoints=(float(nage),),
            steps_per_cycle=2,
            resolution=max(resolution, 2.0),
            origin=pos,
            share_light=True,
        )
        entries.append((tag, nplan, ng, ng.steps()))

    done = [False] * len(entries)
    for yr in range(age):
        for i, e in enumerate(entries):
            if done[i]:
                continue
            try:
                next(e[3])
            except StopIteration:
                done[i] = True
        shared_shadow.reset()
        shared_claims.clear()
        for e in entries:
            e[2].flush_foliage()
        if (yr + 1) % 15 == 0 or yr + 1 == age:
            print(f'  tropical stand year {yr + 1:2d}/{age} ({time.perf_counter() - t0:.1f} s)', flush=True)

    for _, _, _, it in entries:
        for _ in it:
            pass

    tf._recenter_grower_to_local_origin(c_grower)
    h, cr, dbh, basal = _measure_grown(c_grower, float(age))
    print(
        f'GROWN emergent ceiba (seed={seed}, res={resolution}, age={age}yr): '
        f'H={h:.2f}m  crownR={cr:.2f}m  dbh={dbh:.1f}cm  basalR={basal:.3f}m  ({time.perf_counter() - t0:.1f}s)',
        flush=True,
    )
    return ceiba_plan, c_grower, (h, cr, dbh, basal)


def render_preview(wood_verts_56, leaf_verts_56, out_path: pathlib.Path):
    """Save a crisp side-elevation preview of the baked Ceiba (wood + foliage) to inspect visually."""
    import matplotlib
    matplotlib.use('Agg')
    import matplotlib.pyplot as plt

    fig, axes = plt.subplots(1, 2, figsize=(12, 6), dpi=140)
    w = wood_verts_56[:, :3]
    l = leaf_verts_56[:, :3]
    # Subsample cleanly for fast scatter preview
    ws = w[::max(1, len(w) // 80000)]
    ls = l[::max(1, len(l) // 120000)]
    for ax, show_leaves, title in ((axes[0], False, 'Baked Ceiba — wood only'), (axes[1], True, 'Baked Ceiba — wood + leaves')):
        ax.scatter(ws[:, 0], ws[:, 1], s=0.35, c='#4a3d33', alpha=0.85, linewidths=0)
        if show_leaves and len(ls):
            ax.scatter(ls[:, 0], ls[:, 1], s=0.45, c='#2c6b26', alpha=0.45, linewidths=0)
        ax.axhline(0.0, color='#8b6b4a', lw=1.0)
        ax.set_aspect('equal', 'box')
        ax.set_title(title)
        ax.set_xlabel('X (m)')
        ax.set_ylabel('Y (m)')
        ax.grid(alpha=0.2)
    plt.tight_layout()
    plt.savefig(out_path)
    plt.close(fig)
    print(f'wrote preview -> {out_path}', flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    parser.add_argument('--forestmodeler', default='/Users/alexwall/dev/forestmodeler')
    parser.add_argument('--pack', default='assets/forest-scenery/subtropical')
    parser.add_argument('--seed', type=int, default=0, help='0 = median_individual (deterministic clonal genome), >0 = individual seed')
    parser.add_argument('--age', type=int, default=60)
    parser.add_argument('--resolution', type=float, default=1.5)
    parser.add_argument('--latitude', type=float, default=19.0)
    parser.add_argument('--preview', default='/tmp/ceiba_baked_preview.png')
    parser.add_argument('--cache', default='')
    parser.add_argument('--dry-run', action='store_true', help='grow and render preview without modifying pack files')
    args = parser.parse_args()

    repo_root = pathlib.Path(__file__).resolve().parents[1]
    source = pathlib.Path(args.forestmodeler).resolve()
    pack_dir = (repo_root / args.pack).resolve()
    revision = subprocess.run(['git', '-C', str(source), 'rev-parse', 'HEAD'], capture_output=True, text=True).stdout.strip()

    sys.path.insert(0, str(source))
    sys.path.insert(0, str(source / 'scripts'))

    import pickle
    from PIL import Image
    import gardenplans
    if not str(pathlib.Path(gardenplans.__file__).resolve()).startswith(str(source)):
        raise SystemExit(f'gardenplans loaded from {gardenplans.__file__}, not {source}')

    from gardenplans import foliage_fields as ff
    from gardenplans import tiered_forest as tf
    from gardenplans.lod import HERO
    from gardenplans.mesh import Mesh, concat
    from gardenplans.organs import place_leaves as native_place_leaves
    from native_tree_render import blade_meshes as native_blade_meshes

    cache_path = pathlib.Path(args.cache) if args.cache else None
    if cache_path and cache_path.exists():
        plan, grower, (h_meas, cr_meas, dbh_cm, basal_r) = pickle.loads(cache_path.read_bytes())
        print(f'LOADED cached emergent ceiba from {cache_path}: H={h_meas:.2f}m crownR={cr_meas:.2f}m dbh={dbh_cm:.1f}cm', flush=True)
    else:
        plan, grower, (h_meas, cr_meas, dbh_cm, basal_r) = grow_emergent_ceiba(
            source, args.seed, args.age, args.resolution, args.latitude
        )
        if cache_path:
            cache_path.write_bytes(pickle.dumps((plan, grower, (h_meas, cr_meas, dbh_cm, basal_r))))
            print(f'saved cache -> {cache_path}', flush=True)

    # Native organs (sun/shade leaf plasticity via grower.env)
    organs = native_place_leaves(grower.skeleton, float(args.age), plan, env=grower.env)
    cluster = float(getattr(grower.skeleton, 'cluster', 1.0))

    # Hero wood (unpruned, unstraightened) + shoot tubes directly under every leaf
    accel = tf._get_bake_accel()
    real_meshes = accel.plant_meshes_fast if accel is not None else tf.plant_meshes
    whole = dataclasses.replace(HERO, name='hero-whole', min_radius=0.0, straighten=0.0, budget=0)
    shoot, *rest = real_meshes(grower, float(args.age), roots=False, leaves=False, lod=whole, separate_wounds=True)
    wounds = rest[0] if rest else None
    tubes = build_shoot_meshes(organs, plan, grower.skeleton, Mesh, whole.tess)
    wood_mesh = shoot if tubes is None else concat(shoot, tubes)

    # Native folded blade meshes at cluster scale (preserving real canopy leaf area)
    fol_meshes, _audit = native_blade_meshes(
        organs, plan, cluster, max_triangles=20_000_000, individual_cutout=True, lod_tier='hero'
    )

    # Pack 14-float vertex streams matching tiered_forest.py & subtropical/manifest.json nativeMaterials:
    # 0=bark, 1=wounds, 2=foliage_0, 3=foliage_1, 4=foliage_2
    mat_index_by_name = {'bark': 0, 'wounds': 1, 'foliage_0': 2, 'foliage_1': 3, 'foliage_2': 4}
    bark_rgb_lin = np.asarray(plan.bark.colour, dtype=np.float32)

    wood_v_list, wood_i_list, wood_v_count = [], [], 0
    for mat_key, m_obj, part_rgb in (
        ('bark', wood_mesh, bark_rgb_lin),
        ('wounds', wounds, np.array([0.46, 0.36, 0.24], dtype=np.float32)),
    ):
        if m_obj is None or len(m_obj.faces) == 0:
            continue
        vp, np_arr, uvp, fp = tf._zup_mesh_to_yup_arrays(m_obj)
        if mat_key == 'bark':
            uvp = uvp.copy()
            uvp[:, 0] *= 2.0
            uvp[:, 1] *= 3.0
        v56 = np.zeros((len(vp), STRIDE), dtype=np.float32)
        v56[:, 0:3] = vp
        v56[:, 3:6] = np_arr
        v56[:, 6] = 3.0
        v56[:, 7] = 0.52
        v56[:, 8:10] = uvp
        v56[:, 10:13] = part_rgb[None, :]
        v56[:, 13] = float(mat_index_by_name[mat_key])
        wood_v_list.append(v56)
        wood_i_list.append(fp.ravel().astype(np.uint32) + np.uint32(wood_v_count))
        wood_v_count += len(vp)

    wood_verts_56 = np.vstack(wood_v_list)
    wood_indices_local = np.concatenate(wood_i_list).astype(np.uint32)

    # Extend subterranean root collar smoothly down to -0.45 m so sloped coastal hillsides never expose
    # a floating trunk edge and plant-integrity-audit's <= -0.20 m root-collar invariant holds.
    min_wy = float(wood_verts_56[:, 1].min())
    if min_wy > -0.40:
        collar = wood_verts_56[:, 1] <= min_wy + 0.04
        wood_verts_56[collar, 1] -= (min_wy + 0.45)

    leaf_v_list, leaf_i_list, leaf_v_count = [], [], 0
    fol_zup_parts = []
    for i_arch, arch in enumerate(plan.leaves):
        f_name = f'foliage_{i_arch}'
        f_mesh = fol_meshes.get(f_name)
        if f_mesh is None or len(f_mesh.faces) == 0:
            continue
        fol_zup_parts.append(f_mesh)
        vp, np_arr, uvp, fp = tf._zup_mesh_to_yup_arrays(f_mesh)
        arch_rgb_lin = np.asarray(arch.colour, dtype=np.float32)
        v56 = np.zeros((len(vp), STRIDE), dtype=np.float32)
        v56[:, 0:3] = vp
        v56[:, 3:6] = np_arr
        v56[:, 6] = 4.0
        v56[:, 7] = 0.78
        v56[:, 8:10] = uvp
        v56[:, 10:13] = arch_rgb_lin[None, :]
        v56[:, 13] = float(mat_index_by_name[f_name])
        leaf_v_list.append(v56)
        leaf_i_list.append(fp.ravel().astype(np.uint32) + np.uint32(leaf_v_count))
        leaf_v_count += len(vp)

    leaf_verts_56 = np.vstack(leaf_v_list)
    leaf_indices_local = np.concatenate(leaf_i_list).astype(np.uint32)

    # Validate 6-vertex V-folded leaf blade layout expected by prepare-forest-continuum.mjs
    fold = np.array([0, 3, 4, 0, 4, 1, 1, 4, 5, 1, 5, 2], dtype=np.uint32)
    folded = leaf_indices_local.reshape(-1, 12)
    expected = fold[None, :] + (np.arange(len(folded), dtype=np.uint32) * 6)[:, None]
    if not np.array_equal(folded, expected):
        raise SystemExit('ceiba: leaf indices do not match expected 6-vertex V-folded layout')

    # Beer-Lambert own-canopy ambient occlusion (exposure in vertex float 7)
    ff.MAX_PATCHES = 200_000_000
    ff.MAX_VOXELS = 24_000_000
    leaf_tris_local = leaf_indices_local.reshape(-1, 3)
    leaf_tri_mats = np.rint(leaf_verts_56[leaf_tris_local[:, 0], 13]).astype(np.int64)
    leaf_field_materials = {}
    for i_arch, _arch in enumerate(plan.leaves):
        rgba = np.asarray(Image.open(pack_dir / f'ceiba-foliage-{i_arch}-albedo.png').convert('RGBA'), dtype=np.uint8)
        leaf_field_materials[mat_index_by_name[f'foliage_{i_arch}']] = {
            'rgba': rgba,
            'opacity_threshold': 0.35,
            'encoding': 'srgb',
            'wrap': 'clamp',
        }
    field_cell_m = 0.6
    field_origin, field_density, field_moment, _field_report = tf.build_fields(
        leaf_verts_56[:, :3].astype(np.float64),
        leaf_tris_local.astype(np.int64),
        leaf_verts_56[:, 8:10].astype(np.float64),
        leaf_tri_mats,
        leaf_field_materials,
        cell_metres=field_cell_m,
        quadrature_edge_metres=0.5,
        max_patches=ff.MAX_PATCHES,
        max_voxels=ff.MAX_VOXELS,
    )
    exp_grid = tf.exposure_grid(field_density, field_cell_m)
    wood_verts_56[:, 7] = tf._sample_field_exposure(wood_verts_56[:, :3], field_origin, field_cell_m, exp_grid)
    leaf_verts_56[:, 7] = tf._sample_field_exposure(leaf_verts_56[:, :3], field_origin, field_cell_m, exp_grid)

    # Watertight far dome
    merged_fol_zup = fol_zup_parts[0]
    for extra_f in fol_zup_parts[1:]:
        merged_fol_zup = concat(merged_fol_zup, extra_f)
    far_dome_10, _ = tf._build_opaque_crown_dome(merged_fol_zup, 0.0, 0.0, 0.0, basal_r)
    far_dome_10 = far_dome_10.reshape(-1, 10)
    mean_leaf_rgb = (
        field_moment.sum(axis=(0, 1, 2), dtype=np.float64) / max(float(field_density.sum(dtype=np.float64)), 1e-12)
    ).astype(np.float32)
    far_verts_56 = np.zeros((len(far_dome_10), STRIDE), dtype=np.float32)
    far_verts_56[:, :10] = far_dome_10
    is_trunk = far_dome_10[:, 6] < 3.5
    far_verts_56[is_trunk, 10:13] = bark_rgb_lin
    far_verts_56[~is_trunk, 10:13] = mean_leaf_rgb
    far_verts_56[:, 13] = -1.0
    far_indices_local = np.arange(len(far_verts_56), dtype=np.uint32)

    # Diagnostics
    leaf_y = leaf_verts_56[:, 1]
    leaf_r = np.hypot(leaf_verts_56[:, 0], leaf_verts_56[:, 2])
    mesh_max_y = float(max(wood_verts_56[:, 1].max(), leaf_y.max()))
    crown_r_95 = float(np.percentile(leaf_r, 95))
    crown_r_max = float(leaf_r.max())
    low_leaves_pct = 100.0 * float((leaf_y < 2.0).mean())
    low_leaves_5m_pct = 100.0 * float((leaf_y < 5.0).mean())
    print(
        f'PACKED ceiba: wood={len(wood_indices_local)//3:,} tris, '
        f'leaves={len(leaf_indices_local)//12:,} blades ({len(leaf_indices_local)//3:,} tris), '
        f'woodMinY={wood_verts_56[:, 1].min():.2f}m, meshMaxY={mesh_max_y:.2f}m, '
        f'crownR_max={crown_r_max:.2f}m (p95={crown_r_95:.2f}m), '
        f'leaves<2m={low_leaves_pct:.2f}%, leaves<5m={low_leaves_5m_pct:.2f}%',
        flush=True,
    )

    if args.preview:
        render_preview(wood_verts_56, leaf_verts_56, pathlib.Path(args.preview))

    if args.dry_run:
        print('dry-run complete; pack untouched.', flush=True)
        return

    # Splice ONLY prototype id=2 ('ceiba') into assets/forest-scenery/subtropical
    manifest_path = pack_dir / 'manifest.json'
    manifest = json.loads(manifest_path.read_text())
    old_v = np.frombuffer(gzip.decompress((pack_dir / 'vertices.bin.gz').read_bytes()), dtype='<f4').reshape(-1, STRIDE)
    old_i = np.frombuffer(gzip.decompress((pack_dir / 'indices.bin.gz').read_bytes()), dtype='<u4')

    out_v_parts = []
    out_i_parts = []
    v_cursor = 0
    i_cursor = 0

    def append_old_part(rng_obj):
        nonlocal v_cursor, i_cursor
        sl = old_i[rng_obj['firstIndex']:rng_obj['firstIndex'] + rng_obj['indexCount']]
        uniq, inv = np.unique(sl, return_inverse=True)
        part_v = old_v[uniq].astype('<f4')
        part_i = inv.astype('<u4') + np.uint32(v_cursor)
        res = {'firstIndex': int(i_cursor), 'indexCount': int(len(part_i))}
        out_v_parts.append(part_v)
        out_i_parts.append(part_i)
        v_cursor += len(part_v)
        i_cursor += len(part_i)
        return res

    def append_new_part(part_v, part_i_local):
        nonlocal v_cursor, i_cursor
        pv = part_v.astype('<f4')
        pi = part_i_local.astype('<u4') + np.uint32(v_cursor)
        res = {'firstIndex': int(i_cursor), 'indexCount': int(len(pi))}
        out_v_parts.append(pv)
        out_i_parts.append(pi)
        v_cursor += len(pv)
        i_cursor += len(pi)
        return res

    for p in manifest['prototypes']:
        if p['species'] != 'ceiba':
            p['wood'] = {**p['wood'], **append_old_part(p['wood'])}
            p['leaf'] = {**p['leaf'], **append_old_part(p['leaf'])}
            p['far'] = {**p['far'], **append_old_part(p['far'])}
        else:
            p['age'] = int(args.age)
            p['wood'] = {**p['wood'], **append_new_part(wood_verts_56, wood_indices_local)}
            p['leaf'] = {**p['leaf'], **append_new_part(leaf_verts_56, leaf_indices_local)}
            p['far'] = {**p['far'], **append_new_part(far_verts_56, far_indices_local)}
            pts = np.vstack([wood_verts_56[:, :3], leaf_verts_56[:, :3], far_verts_56[:, :3]]).astype(np.float64)
            low, high = pts.min(axis=0), pts.max(axis=0)
            centre = 0.5 * (low + high)
            box = np.array([[high[k] if bits & (1 << k) else low[k] for k in range(3)] for bits in range(8)])
            p['low'] = [round(float(v), 4) for v in low]
            p['high'] = [round(float(v), 4) for v in high]
            p['centre'] = [round(float(v), 4) for v in centre]
            p['radius'] = round(float(np.linalg.norm(box - centre, axis=1).max()) + 1e-3, 4)
            p['heightMetres'] = round(mesh_max_y, 4)
            p['crownRadiusMetres'] = round(crown_r_95, 4)
            p['crownRadius'] = round(crown_r_95, 4)
            p['dbhCentimetres'] = round(float(dbh_cm), 2)
            p['basalRadius'] = round(float(basal_r), 4)
            p['stature'] = 'full-grown'
            p['bake'] = {
                'script': 'scripts/bake-forest-ceiba.py',
                'forestmodeler': revision,
                'seed': int(args.seed),
                'age': int(args.age),
                'resolution': float(args.resolution),
                'latitudeDegrees': float(args.latitude),
                'growth': 'competitive tropical emergent stand (SiteShadowGrid + SiteSoilField) + whole hero wood + shoot_meshes + native_tree_render.blade_meshes',
            }

    all_v = np.vstack(out_v_parts).astype('<f4')
    all_i = np.concatenate(out_i_parts).astype('<u4')
    v_raw = all_v.tobytes()
    i_raw = all_i.tobytes()

    v_gz = gzip.compress(v_raw, compresslevel=9, mtime=0)
    i_gz = gzip.compress(i_raw, compresslevel=9, mtime=0)
    (pack_dir / 'vertices.bin.gz').write_bytes(v_gz)
    (pack_dir / 'indices.bin.gz').write_bytes(i_gz)

    manifest['files']['vertices.bin'] = {
        'bytes': len(v_raw),
        'sha256': sha256_bytes(v_raw),
        'gzip': {'file': 'vertices.bin.gz', 'bytes': len(v_gz), 'sha256': sha256_bytes(v_gz)},
        'vertexCount': int(len(all_v)),
    }
    manifest['files']['indices.bin'] = {
        'bytes': len(i_raw),
        'sha256': sha256_bytes(i_raw),
        'gzip': {'file': 'indices.bin.gz', 'bytes': len(i_gz), 'sha256': sha256_bytes(i_gz)},
        'indexCount': int(len(all_i)),
    }
    manifest_path.write_text(json.dumps(manifest, indent=2) + '\n')
    print(
        f'UPDATED {pack_dir}: {len(all_v):,} vertices ({len(v_gz)/1048576:.2f} MiB gz), '
        f'{len(all_i):,} indices ({len(i_gz)/1048576:.2f} MiB gz)',
        flush=True,
    )


if __name__ == '__main__':
    main()
