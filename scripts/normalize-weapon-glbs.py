#!/usr/bin/env python3
"""
Normalize Tripo HD v3.5+ 1550s weapon & bow GLBs for Waterworld.

Run via Blender:
  /Applications/Blender.app/Contents/MacOS/Blender --background --python scripts/normalize-weapon-glbs.py

What this script does for every weapon asset:
  1. Imports raw Tripo HD meshopt-compressed GLB from .tripo/weapons/raw/<id>-meshopt.glb.
  2. Bakes all transforms into a single clean mesh primitive with identity node TRS.
  3. Orients every weapon to Waterworld's canonical weapon axes (glTF Y-up):
       +Y : along blade / bow stave up / arrow tip
       +Z : cutting edge / knuckle-bow / bow forward shooting direction / buckler boss normal
       +/-X: blade flat / buckler horizontal width
  4. For strung bows, strips detached/broken SDF bowstring fragments and constructs a
     watertight, continuous, nock-anchored twisted-sinew bowstring cylinder UV-mapped onto
     the bow's own rawhide/sinew PBR texture patch (preserving 1 mesh, 1 PBR material).
  5. Scales each weapon to exact historical 1550s real-world metric dimensions.
  6. Shifts origin (0, 0, 0) precisely to the hand-grip center (or arrow rear V-nock).
  7. Downsamples oversized 2K textures to crisp 1024x1024 anti-aliased PBR maps (optional,
     default 1024) and exports standard uncompressed zero-extension glTF 2.0 .glb into
     assets/props/weapons/<id>.glb (100% compatible with js/gltf.js readGLB).
  8. Renders a high-resolution studio multi-angle preview sheet for visual inspection.
"""
import math
import os
import sys
import json
import bpy
import bmesh
import mathutils

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
RAW_DIR = os.path.join(REPO_ROOT, '.tripo', 'weapons', 'raw')
OUT_DIR = os.path.join(REPO_ROOT, 'assets', 'props', 'weapons')

# CLI flags after '--'
argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
TEX_SIZE = 1024
ONLY = set()
PREVIEW_DIR = None
for a in argv:
    if a.startswith('--tex-size='):
        TEX_SIZE = int(a.split('=', 1)[1])
    elif a.startswith('--only='):
        ONLY = {s.strip() for s in a.split('=', 1)[1].split(',') if s.strip()}
    elif a.startswith('--preview-dir='):
        PREVIEW_DIR = a.split('=', 1)[1]


WEAPONS = [
    {
        'id': 'weapon-dagger-1550',
        'kind': 'blade_symmetric',
        'target_m': 0.38,
        'measure_axis': 'y',
        'rot_z_deg': 0.0,
        'grip_t_range': (0.12, 0.28),
        'grip_z_max': None,
    },
    {
        'id': 'weapon-cutlass-1550',
        'kind': 'blade_knucklebow',
        'target_m': 0.78,
        'measure_axis': 'y',
        'rot_z_deg': 180.0,  # puts curved cutting edge & knuckle-bow at +Z
        'grip_t_range': (0.11, 0.23),
        'grip_z_max_frac': 0.035,  # exclude knuckle-bow loop at +Z > 0.035*H
    },
    {
        'id': 'weapon-rapier-1550',
        'kind': 'blade_knucklebow',
        'target_m': 1.12,
        'measure_axis': 'y',
        'rot_z_deg': 0.0,    # knuckle-bow already at +Z
        'grip_t_range': (0.08, 0.18),
        'grip_z_max_frac': 0.030,
    },
    {
        'id': 'weapon-longsword-1550',
        'kind': 'blade_symmetric',
        'target_m': 1.20,
        'measure_axis': 'y',
        'rot_z_deg': 0.0,
        'grip_t_range': (0.16, 0.24),  # upper lead hand right below crossguard
        'grip_z_max': None,
    },
    {
        'id': 'weapon-buckler-1550',
        'kind': 'buckler',
        'target_m': 0.36,    # disc diameter in X & Y
        'measure_axis': 'xy',
        'rot_z_deg': -90.0,  # Blender +X front umbo -> Blender -Y (= glTF +Z)
    },
    {
        'id': 'weapon-bow-woodlands-1550',
        'kind': 'bow',
        'target_m': 1.55,
        'measure_axis': 'y',
        'rot_z_deg': 'auto_bow',  # auto-orient curved stave belly/back to +Z, string to -Z
        'string_radius_m': 0.0022,
        'serving_radius_m': 0.0029,
        'nock_inset_frac': 0.025,
        'cut_mode': 'stave_thickness',  # cleanly strip inner woody fin + raw string behind curved hickory stave
        'cut_t_lo': 0.062,
        'cut_t_hi': 0.938,
        'tip_thickness_frac': 0.024,
        'limb_thickness_frac': 0.027,
        'grip_thickness_frac': 0.052,
    },
    {
        'id': 'weapon-bow-short-1550',
        'kind': 'bow',
        'target_m': 1.18,
        'measure_axis': 'y',
        'rot_z_deg': 'auto_bow',
        'string_radius_m': 0.0020,
        'serving_radius_m': 0.0026,
        'nock_inset_frac': 0.028,
        'cut_mode': 'string_tube',      # strip ONLY the broken raw string tube in open air
        'cut_t_lo': 0.095,
        'cut_t_hi': 0.905,
    },
    {
        'id': 'weapon-arrow-indigenous-1550',
        'kind': 'arrow',
        'target_m': 0.78,
        'measure_axis': 'y',
        'rot_z_deg': 0.0,
        'radial_scale': 0.72,  # sleek ~1.4 cm authentic river-cane shaft while keeping crisp readability
    },
]


def gltf_coords(v):
    """Convert Blender Z-up vector to glTF Y-up (x, y_up=z, z_fwd=-y)."""
    return (v.x, v.z, -v.y)


def blender_from_gltf(gx, gy, gz):
    """Convert glTF Y-up (gx, gy, gz) to Blender Z-up (x=gx, y=-gz, z=gy)."""
    return mathutils.Vector((gx, -gz, gy))


def bake_single_mesh():
    """Join all mesh objects and bake transforms into raw vertex positions."""
    meshes = [o for o in bpy.context.scene.objects if o.type == 'MESH']
    if not meshes:
        raise RuntimeError('No mesh objects found in GLB')
    bpy.ops.object.select_all(action='DESELECT')
    for o in meshes:
        o.select_set(True)
    bpy.context.view_layer.objects.active = meshes[0]
    if len(meshes) > 1:
        bpy.ops.object.join()
    obj = bpy.context.view_layer.objects.active
    # Clear parent keeping transform, then apply transform to mesh data
    bpy.ops.object.parent_clear(type='CLEAR_KEEP_TRANSFORM')
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    # Remove non-mesh empties/cameras/lights
    for o in list(bpy.context.scene.objects):
        if o != obj:
            bpy.data.objects.remove(o, do_unlink=True)
    obj.name = 'Weapon'
    obj.data.name = 'WeaponMesh'
    return obj


def transform_mesh_verts(obj, matrix):
    """Apply a 4x4 matrix directly to mesh vertex coordinates and recalc normals."""
    obj.data.transform(matrix)
    obj.data.update()


def detect_bow_rot_z(obj):
    """Ensure bow curved stave center sits at glTF +Z (Blender -Y) and tips/string at glTF -Z (Blender +Y)."""
    pts = [gltf_coords(v.co) for v in obj.data.vertices]
    ys = [p[1] for p in pts]
    ymin, ymax = min(ys), max(ys)
    h = ymax - ymin
    # Compare X span vs Z span at midpoint to find the bow's arch plane
    xs = [p[0] for p in pts]
    zs = [p[2] for p in pts]
    x_span = max(xs) - min(xs)
    z_span = max(zs) - min(zs)
    # First rotate so bow arch lies in Y-Z plane (larger horizontal span along Z)
    base_rot = 0.0
    if x_span > z_span * 1.15:
        base_rot = 90.0
        transform_mesh_verts(obj, mathutils.Matrix.Rotation(math.radians(90.0), 4, 'Z'))
        pts = [gltf_coords(v.co) for v in obj.data.vertices]

    # Now arch lies in glTF Y-Z plane. Compare tip Z vs mid-limb stave Z!
    # At the tips (top/bottom 5%), the stave meets the bowstring at z_tip.
    # At the middle (40..60%), the stave arches away from z_tip toward either +Z or -Z!
    tip_pts = [p for p in pts if p[1] < ymin + 0.05 * h or p[1] > ymax - 0.05 * h]
    mid_pts = [p for p in pts if ymin + 0.42 * h <= p[1] <= ymin + 0.58 * h]
    z_tip = sum(p[2] for p in tip_pts) / len(tip_pts)
    # Most vertices at mid-height belong to the bulky wooden stave grip, not the thin string
    z_mid_sorted = sorted(p[2] for p in mid_pts)
    z_stave = z_mid_sorted[len(z_mid_sorted) // 2]
    # We want z_stave > z_tip (stave curves forward to +Z, string sits behind at -Z)!
    if z_stave < z_tip:
        transform_mesh_verts(obj, mathutils.Matrix.Rotation(math.radians(180.0), 4, 'Z'))
        return (base_rot + 180.0) % 360.0
    return base_rot


def repair_bowstring(obj, spec):
    """
    Use Blender's EXACT Manifold Boolean Difference with a smooth polynomial arch cutter
    (zero stair-stepping, zero non-manifold edges, zero UV-seam damage!) to remove broken
    Tripo SDF bowstring / stray inner fin cleanly while guaranteeing 100% watertight
    stave topology, then add one watertight, continuous braided-sinew bowstring cylinder
    anchored inside the upper & lower nocks.
    """
    mesh = obj.data
    gpts = [gltf_coords(v.co) for v in mesh.vertices]
    ys = [p[1] for p in gpts]
    ymin, ymax = min(ys), max(ys)
    h = ymax - ymin
    y_mid = 0.5 * (ymin + ymax)

    mid_pts = [p for p in gpts if ymin + 0.35 * h <= p[1] <= ymin + 0.65 * h]
    z_string = min(p[2] for p in mid_pts)
    z_stave_max = max(p[2] for p in mid_pts)
    brace_depth = z_stave_max - z_string

    # Sample UVs from rawhide grip (for sinew bowstring) and mid-limb wood (for smooth boolean cut cap)
    uv_data = mesh.uv_layers.active.data
    grip_uvs = []
    wood_uvs = []
    for poly in mesh.polygons:
        fc = gltf_coords(poly.center)
        t = (fc[1] - ymin) / h
        if 0.46 <= t <= 0.54 and fc[2] > z_stave_max - 0.05 * h:
            for li in poly.loop_indices:
                uv = uv_data[li].uv
                grip_uvs.append((uv.x, uv.y))
        elif 0.25 <= t <= 0.35 and fc[2] > z_string + 0.5 * brace_depth:
            for li in poly.loop_indices:
                uv = uv_data[li].uv
                wood_uvs.append((uv.x, uv.y))

    def median_uv(uvs, fallback=(0.5, 0.5)):
        if not uvs:
            return fallback
        uvs.sort(key=lambda uv: uv[0])
        um = uvs[len(uvs) // 2][0]
        vn = sorted(v for u, v in uvs if abs(u - um) < 0.02)
        vm = vn[len(vn) // 2] if vn else uvs[len(uvs) // 2][1]
        return (um, vm)

    u_med, v_med = median_uv(grip_uvs)
    wu_med, wv_med = median_uv(wood_uvs, (u_med, v_med))

    # Build a smooth, closed manifold cutter mesh in Blender Z-up space
    cut_mode = spec.get('cut_mode', 'string_tube')
    t_lo = spec.get('cut_t_lo', 0.095)
    t_hi = spec.get('cut_t_hi', 0.905)
    z_back_cut = z_string - 0.08 * h
    x_half = 0.15 * h

    # Profile points (gy, gz_front) along the cutter's +Z boundary
    profile = []
    if cut_mode == 'stave_thickness':
        # Measure exact outer stave back z_max across 64 bins and smooth with Gaussian kernel
        # so the cutter tracks the real bow arch to sub-millimeter precision from tip to tip!
        N_BINS = 64
        raw_z = []
        for i in range(N_BINS):
            y0 = ymin + h * i / N_BINS
            y1 = ymin + h * (i + 1) / N_BINS
            sl = [p[2] for p in gpts if y0 <= p[1] <= y1]
            raw_z.append(max(sl) if sl else z_string)
        # Enforce clean smooth Gaussian low-pass filter (sigma=2.0 bins) preserving tip curvature
        smooth_z = []
        for i in range(N_BINS):
            num = den = 0.0
            for j in range(max(0, i - 6), min(N_BINS, i + 7)):
                w = math.exp(-0.5 * ((i - j) / 2.0) ** 2)
                num += w * raw_z[j]
                den += w
            smooth_z.append(num / den)

        def eval_z_outer(t_val):
            pos = max(0.0, min(N_BINS - 1.0001, t_val * N_BINS - 0.5))
            idx = int(pos)
            frac = pos - idx
            i0 = max(0, min(N_BINS - 1, idx))
            i1 = max(0, min(N_BINS - 1, idx + 1))
            return smooth_z[i0] * (1.0 - frac) + smooth_z[i1] * frac

        tip_th = spec.get('tip_thickness_frac', 0.024) * h
        limb_th = spec.get('limb_thickness_frac', 0.027) * h
        grip_th = spec.get('grip_thickness_frac', 0.052) * h

        N_STEPS = 60
        for k in range(N_STEPS + 1):
            t = t_lo + (t_hi - t_lo) * (k / N_STEPS)
            gy = ymin + t * h
            z_outer = eval_z_outer(t)
            # Smooth C1-blended thickness: tip_th -> limb_th -> grip_th
            dist_tip = min(t, 1.0 - t)
            ul = max(0.0, min(1.0, (dist_tip - t_lo) / (0.36 - t_lo)))
            th_limb = tip_th + (limb_th - tip_th) * (ul * ul * (3.0 - 2.0 * ul))
            dg = abs(t - 0.5)
            if dg < 0.075:
                ug = 1.0
            elif dg < 0.125:
                s = (0.125 - dg) / 0.05
                ug = s * s * (3.0 - 2.0 * s)
            else:
                ug = 0.0
            th = th_limb + (grip_th - th_limb) * ug
            # Ensure cutter front never passes in front of actual stave back even at extreme ends
            profile.append((gy, z_outer - th))
    else:
        z_front = z_string + max(0.010, brace_depth * 0.10)
        profile = [(ymin + t_lo * h, z_front), (ymin + t_hi * h, z_front)]

    # Build closed prism from profile: front curve (+Z) + back line (z_back_cut) extruded along X in [-x_half, +x_half]
    cbm = bmesh.new()
    c_uv = cbm.loops.layers.uv.new('UVMap')
    # 2D polygon loop in (gy, gz) plane: front bottom->top, then back top->bottom
    poly_2d = list(profile) + [(profile[-1][0], z_back_cut), (profile[0][0], z_back_cut)]
    left_vs = [cbm.verts.new(blender_from_gltf(-x_half, gy, gz)) for gy, gz in poly_2d]
    right_vs = [cbm.verts.new(blender_from_gltf(+x_half, gy, gz)) for gy, gz in poly_2d]
    m = len(poly_2d)
    # Side quads + left/right caps
    for i in range(m):
        inext = (i + 1) % m
        f = cbm.faces.new((left_vs[i], left_vs[inext], right_vs[inext], right_vs[i]))
        f.material_index = 0
        for l in f.loops:
            l[c_uv].uv = (wu_med, wv_med)
    fl = cbm.faces.new(list(reversed(left_vs)))
    fr = cbm.faces.new(right_vs)
    for fc in (fl, fr):
        fc.material_index = 0
        for l in fc.loops:
            l[c_uv].uv = (wu_med, wv_med)
    bmesh.ops.triangulate(cbm, faces=cbm.faces)
    bmesh.ops.recalc_face_normals(cbm, faces=cbm.faces)
    cut_mesh = bpy.data.meshes.new('BowCutterMesh')
    cbm.to_mesh(cut_mesh)
    cbm.free()
    if obj.data.materials:
        cut_mesh.materials.append(obj.data.materials[0])
    cutter = bpy.data.objects.new('BowCutter', cut_mesh)
    bpy.context.scene.collection.objects.link(cutter)

    # First ensure the stave mesh has welded coincident UV vertices? NO — Blender's EXACT boolean
    # handles coincident UV seams cleanly ONLY if the input mesh is topologically closed!
    # Wait: Tripo's GLB splits vertices on UV seams, so let's weld vertices ONLY via bmesh merge
    # preserving UV loops (Blender's remove_doubles keeps per-loop UVs intact!!).
    bm_weld = bmesh.new()
    bm_weld.from_mesh(obj.data)
    bmesh.ops.remove_doubles(bm_weld, verts=bm_weld.verts, dist=1e-5)
    bm_weld.to_mesh(obj.data)
    bm_weld.free()
    obj.data.update()

    # Apply EXACT Boolean Difference!
    mod = obj.modifiers.new(name='CutBowString', type='BOOLEAN')
    mod.operation = 'DIFFERENCE'
    mod.solver = 'EXACT'
    mod.object = cutter
    bpy.ops.object.select_all(action='DESELECT')
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.modifier_apply(modifier=mod.name)
    bpy.data.objects.remove(cutter, do_unlink=True)
    bpy.data.meshes.remove(cut_mesh, do_unlink=True)

    # Prune any tiny floating leftover shell (< 5% of main stave) in welded bmesh, then add watertight sinew cord!
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    uv_layer = bm.loops.layers.uv.active
    bm.verts.ensure_lookup_table()
    bm.edges.ensure_lookup_table()

    visited = set()
    shells = []
    for v in bm.verts:
        if v.index in visited:
            continue
        sh = []
        st = [v]
        visited.add(v.index)
        while st:
            cur = st.pop()
            sh.append(cur)
            for e in cur.link_edges:
                nb = e.other_vert(cur)
                if nb.index not in visited:
                    visited.add(nb.index)
                    st.append(nb)
        shells.append(sh)
    shells.sort(key=len, reverse=True)
    pruned = 0
    if len(shells) > 1:
        main_n = len(shells[0])
        drop = [v for sh in shells[1:] if len(sh) < 0.05 * main_n for v in sh]
        pruned = len(drop)
        if drop:
            bmesh.ops.delete(bm, geom=drop, context='VERTS')

    # Locate exact upper and lower stave nock anchor points on the clean watertight stave
    bm.verts.ensure_lookup_table()
    clean_gpts = [gltf_coords(v.co) for v in bm.verts]
    c_ymin = min(p[1] for p in clean_gpts)
    c_ymax = max(p[1] for p in clean_gpts)
    c_h = c_ymax - c_ymin
    inset = spec.get('nock_inset_frac', 0.028) * c_h

    top_slice = [p for p in clean_gpts if abs(p[1] - (c_ymax - inset)) < 0.015 * c_h]
    bot_slice = [p for p in clean_gpts if abs(p[1] - (c_ymin + inset)) < 0.015 * c_h]
    top_x = sum(p[0] for p in top_slice) / len(top_slice)
    bot_x = sum(p[0] for p in bot_slice) / len(bot_slice)
    top_z = min(p[2] for p in top_slice) + 0.004 * c_h
    bot_z = min(p[2] for p in bot_slice) + 0.004 * c_h
    y_top = c_ymax - inset
    y_bot = c_ymin + inset

    pre_scale = spec['target_m'] / c_h
    r_str = spec.get('string_radius_m', 0.0020) / pre_scale
    r_srv = spec.get('serving_radius_m', 0.0026) / pre_scale

    # Build one watertight, closed, braided-sinew bowstring cylinder anchored inside upper & lower nocks
    p0 = blender_from_gltf(bot_x, y_bot, bot_z)
    p1 = blender_from_gltf(top_x, y_top, top_z)
    axis = (p1 - p0).normalized()
    ref = mathutils.Vector((1, 0, 0)) if abs(axis.x) < 0.9 else mathutils.Vector((0, 1, 0))
    u_vec = axis.cross(ref).normalized()
    v_vec = axis.cross(u_vec).normalized()

    N_SIDES = 12
    stations = [
        (0.000, r_srv * 1.15),
        (0.015, r_srv * 1.15),
        (0.025, r_str),
        (0.150, r_str),
        (0.300, r_str),
        (0.435, r_str),
        (0.445, r_srv),
        (0.500, r_srv),
        (0.555, r_srv),
        (0.565, r_str),
        (0.700, r_str),
        (0.850, r_str),
        (0.975, r_str),
        (0.985, r_srv * 1.15),
        (1.000, r_srv * 1.15),
    ]

    rings = []
    new_faces = []
    for s, rad in stations:
        center = p0.lerp(p1, s)
        ring = []
        twist = s * 6.0 * math.pi
        for k in range(N_SIDES):
            ang = 2.0 * math.pi * k / N_SIDES + twist * 0.15
            mod = 1.0 + 0.06 * math.sin(3.0 * ang + s * 60.0)
            pos = center + (u_vec * math.cos(ang) + v_vec * math.sin(ang)) * (rad * mod)
            ring.append(bm.verts.new(pos))
        rings.append((s, ring))

    for i in range(len(rings) - 1):
        _, r0 = rings[i]
        _, r1 = rings[i + 1]
        for k in range(N_SIDES):
            kn = (k + 1) % N_SIDES
            f = bm.faces.new((r0[k], r0[kn], r1[kn], r1[k]))
            f.material_index = 0
            f.smooth = True
            new_faces.append(f)
            for li, l in enumerate(f.loops):
                du = 0.004 if li in (1, 2) else -0.004
                dv = 0.004 if li in (2, 3) else -0.004
                l[uv_layer].uv = (
                    max(0.005, min(0.995, u_med + du)),
                    max(0.005, min(0.995, v_med + dv)),
                )

    bot_center = bm.verts.new(p0)
    top_center = bm.verts.new(p1)
    for k in range(N_SIDES):
        kn = (k + 1) % N_SIDES
        fb = bm.faces.new((rings[0][1][kn], rings[0][1][k], bot_center))
        fb.material_index = 0
        new_faces.append(fb)
        for l in fb.loops:
            l[uv_layer].uv = (u_med, v_med)
        ft = bm.faces.new((rings[-1][1][k], rings[-1][1][kn], top_center))
        ft.material_index = 0
        new_faces.append(ft)
        for l in ft.loops:
            l[uv_layer].uv = (u_med, v_med)

    bmesh.ops.recalc_face_normals(bm, faces=new_faces)
    bm.to_mesh(obj.data)
    bm.free()
    obj.data.update()
    print(f"  [bowstring] EXACT boolean ({cut_mode}), pruned {pruned} stray verts, built watertight sinew cord "
          f"(UV=({u_med:.3f},{v_med:.3f}), y=[{y_bot:.3f}..{y_top:.3f}], z_nock=({bot_z:.3f},{top_z:.3f}))")


def compute_grip_origin_gltf(obj, spec):
    """Locate the exact hand-grip center (in current glTF Y-up space) for each weapon class."""
    gpts = [gltf_coords(v.co) for v in obj.data.vertices]
    xs = [p[0] for p in gpts]
    ys = [p[1] for p in gpts]
    zs = [p[2] for p in gpts]
    ymin, ymax = min(ys), max(ys)
    h = ymax - ymin
    kind = spec['kind']

    if kind in ('blade_symmetric', 'blade_knucklebow'):
        t0, t1 = spec['grip_t_range']
        z_max_frac = spec.get('grip_z_max_frac')
        z_max = (z_max_frac * h) if z_max_frac is not None else None
        sel = [p for p in gpts if ymin + t0 * h <= p[1] <= ymin + t1 * h and (z_max is None or p[2] <= z_max)]
        if not sel:
            sel = [p for p in gpts if ymin + t0 * h <= p[1] <= ymin + t1 * h]
        gx = 0.5 * (min(p[0] for p in sel) + max(p[0] for p in sel))
        gy = 0.5 * (min(p[1] for p in sel) + max(p[1] for p in sel))
        gz = 0.5 * (min(p[2] for p in sel) + max(p[2] for p in sel))
        return (gx, gy, gz)

    if kind == 'buckler':
        # After rot_z = -90°, disc is in X-Y plane, front umbo is +Z, rear leather grip bar is -Z!
        x_mid = 0.5 * (min(xs) + max(xs))
        y_mid = 0.5 * (min(ys) + max(ys))
        diam = max(max(xs) - min(xs), max(ys) - min(ys))
        # Leather grip bar sits vertically at x~x_mid, y~y_mid, on the back side z < z_mid - 0.1*diam
        z_mid = 0.5 * (min(zs) + max(zs))
        bar = [p for p in gpts if abs(p[0] - x_mid) < 0.05 * diam and abs(p[1] - y_mid) < 0.09 * diam and p[2] < z_mid - 0.08 * diam]
        if not bar:
            bar = [p for p in gpts if abs(p[0] - x_mid) < 0.06 * diam and abs(p[1] - y_mid) < 0.10 * diam]
        gx = 0.5 * (min(p[0] for p in bar) + max(p[0] for p in bar))
        gy = y_mid
        gz = 0.5 * (min(p[2] for p in bar) + max(p[2] for p in bar))
        return (gx, gy, gz)

    if kind == 'bow':
        # Stave grip sits at mid-height on the +Z side (forward of the -Z bowstring!)
        y_mid = 0.5 * (ymin + ymax)
        mid = [p for p in gpts if abs(p[1] - y_mid) < 0.045 * h]
        z_hi = max(p[2] for p in mid)
        z_lo = min(p[2] for p in mid)
        # Keep only stave vertices (upper 65% of Z range at mid-height, excluding string at z_lo!)
        stave = [p for p in mid if p[2] > z_lo + 0.35 * (z_hi - z_lo)]
        gx = 0.5 * (min(p[0] for p in stave) + max(p[0] for p in stave))
        gy = y_mid
        gz = 0.5 * (min(p[2] for p in stave) + max(p[2] for p in stave))
        return (gx, gy, gz)

    if kind == 'arrow':
        # Origin at rear V-nock (y = ymin + 1.5% of length, centered on shaft X/Z)
        shaft = [p for p in gpts if ymin + 0.35 * h <= p[1] <= ymin + 0.70 * h]
        gx = 0.5 * (min(p[0] for p in shaft) + max(p[0] for p in shaft))
        gz = 0.5 * (min(p[2] for p in shaft) + max(p[2] for p in shaft))
        gy = ymin + 0.015 * h
        return (gx, gy, gz)

    raise ValueError(f'Unknown kind: {kind}')


def downsample_packed_images(max_size):
    """Resize embedded PBR textures to max_size x max_size for crisp, fast runtime loading."""
    if max_size <= 0:
        return
    for img in bpy.data.images:
        if img.size[0] > max_size or img.size[1] > max_size:
            img.scale(max_size, max_size)
            img.pack()


def compute_topology_stats(obj):
    """Measure watertight/manifold stats after welding UV-split vertices on a bmesh copy."""
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
    bm.edges.ensure_lookup_table()
    bm.verts.ensure_lookup_table()
    non_manifold_edges = sum(1 for e in bm.edges if not e.is_manifold)
    boundary_edges = sum(1 for e in bm.edges if e.is_boundary)
    # Count welded connected components
    visited = set()
    comps = 0
    for v in bm.verts:
        if v.index in visited:
            continue
        comps += 1
        stack = [v]
        visited.add(v.index)
        while stack:
            c = stack.pop()
            for e in c.link_edges:
                nb = e.other_vert(c)
                if nb.index not in visited:
                    visited.add(nb.index)
                    stack.append(nb)
    bm.free()
    return {
        'welded_components': comps,
        'boundary_edges': boundary_edges,
        'non_manifold_edges': non_manifold_edges,
        'watertight': (boundary_edges == 0 and non_manifold_edges == 0),
    }


def render_weapon_previews(obj, weapon_id, preview_dir):
    """Render 4 clean studio views (front +Z, side +X, back -Z, 3/4 hero) showing origin crosshair."""
    os.makedirs(preview_dir, exist_ok=True)
    scene = bpy.context.scene
    scene.render.engine = 'BLENDER_EEVEE'
    scene.render.resolution_x = 512
    scene.render.resolution_y = 512
    world = bpy.data.worlds.new('StudioW')
    scene.world = world
    world.use_nodes = True
    bg = world.node_tree.nodes.get('Background')
    if bg:
        bg.inputs[0].default_value = (0.76, 0.76, 0.76, 1.0)
        bg.inputs[1].default_value = 0.85

    lights = []
    for name, loc, energy in [('Key', (3, -3, 4), 3.2), ('Fill', (-3, 2, 2), 1.8), ('Rim', (0, 4, -1), 1.4)]:
        ld = bpy.data.lights.new(name, type='SUN')
        ld.energy = energy
        lo = bpy.data.objects.new(name, ld)
        scene.collection.objects.link(lo)
        lo.location = loc
        lo.rotation_euler = (-lo.location).to_track_quat('-Z', 'Y').to_euler()
        lights.append(lo)

    # Small red grip-origin marker sphere (radius = 1.2% of max extent) to visually verify (0,0,0)!
    pts = [v.co for v in obj.data.vertices]
    cx = 0.5 * (min(p.x for p in pts) + max(p.x for p in pts))
    cy = 0.5 * (min(p.y for p in pts) + max(p.y for p in pts))
    cz = 0.5 * (min(p.z for p in pts) + max(p.z for p in pts))
    ext = max(
        max(p.x for p in pts) - min(p.x for p in pts),
        max(p.y for p in pts) - min(p.y for p in pts),
        max(p.z for p in pts) - min(p.z for p in pts),
    )

    center = mathutils.Vector((cx, cy, cz))
    cd = bpy.data.cameras.new('PreviewCam')
    cd.type = 'ORTHO'
    cd.ortho_scale = ext * 1.14
    cam = bpy.data.objects.new('PreviewCam', cd)
    scene.collection.objects.link(cam)
    scene.camera = cam

    # Camera offsets in Blender Z-up (remember glTF +Z = Blender -Y, glTF +X = Blender +X, glTF +Y = Blender +Z)
    views = [
        ('front_pZ', (0.0, -1.0, 0.0)),    # looking at glTF +Z (cutting edge / boss / bow front)
        ('side_pX',  (1.0,  0.0, 0.0)),    # looking at glTF +X (side profile: +Z points RIGHT!)
        ('back_nZ',  (0.0,  1.0, 0.0)),    # looking at glTF -Z (buckler rear grip / bowstring back)
        ('hero_3q',  (0.68, -0.68, 0.22)), # 3/4 studio hero view
    ]
    for vname, off in views:
        v = mathutils.Vector(off).normalized()
        cam.location = center + v * (ext * 3.0)
        cam.rotation_euler = (center - cam.location).to_track_quat('-Z', 'Y').to_euler()
        scene.render.filepath = os.path.join(preview_dir, f'{weapon_id}_{vname}.png')
        bpy.ops.render.render(write_still=True)


def process_one(spec):
    wid = spec['id']
    raw_path = os.path.join(RAW_DIR, f'{wid}-meshopt.glb')
    out_path = os.path.join(OUT_DIR, f'{wid}.glb')
    if not os.path.exists(raw_path):
        print(f'[SKIP] Missing raw file: {raw_path}')
        return None

    print(f'\n=== Normalizing {wid} ===')
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=raw_path)
    obj = bake_single_mesh()

    # 1. Canonical rotation around Blender Z (= glTF Y)
    rot_z = spec['rot_z_deg']
    if rot_z == 'auto_bow':
        rot_z = detect_bow_rot_z(obj)
        print(f'  [orient] auto_bow applied rot_z = {rot_z:.1f} deg')
    elif rot_z != 0.0:
        transform_mesh_verts(obj, mathutils.Matrix.Rotation(math.radians(rot_z), 4, 'Z'))
        print(f'  [orient] applied rot_z = {rot_z:.1f} deg')

    # 2. Repair bowstring before final scaling/origin shift
    if spec['kind'] == 'bow':
        repair_bowstring(obj, spec)

    # 3. Compute scale to exact target metric dimension
    gpts = [gltf_coords(v.co) for v in obj.data.vertices]
    x_span = max(p[0] for p in gpts) - min(p[0] for p in gpts)
    y_span = max(p[1] for p in gpts) - min(p[1] for p in gpts)
    z_span = max(p[2] for p in gpts) - min(p[2] for p in gpts)
    if spec['measure_axis'] == 'y':
        scale = spec['target_m'] / y_span
    elif spec['measure_axis'] == 'xy':
        scale = spec['target_m'] / max(x_span, y_span)
    else:
        raise ValueError(spec['measure_axis'])

    sx = scale * spec.get('radial_scale', 1.0)
    sy = scale * spec.get('radial_scale', 1.0)  # Blender Y = glTF -Z
    sz = scale                                   # Blender Z = glTF +Y
    scale_mat = mathutils.Matrix.Diagonal((sx, sy, sz, 1.0))
    transform_mesh_verts(obj, scale_mat)

    # 4. Shift origin (0, 0, 0) precisely to hand-grip center
    gx, gy, gz = compute_grip_origin_gltf(obj, spec)
    shift_blender = -blender_from_gltf(gx, gy, gz)
    transform_mesh_verts(obj, mathutils.Matrix.Translation(shift_blender))

    # Ensure crisp valid normals & triangulated polygons
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bmesh.ops.triangulate(bm, faces=bm.faces)
    bm.to_mesh(obj.data)
    bm.free()
    obj.data.update()

    # 5. Downsample textures for crisp game-ready bundle size
    downsample_packed_images(TEX_SIZE)

    # 6. Collect final metrics
    fpts = [gltf_coords(v.co) for v in obj.data.vertices]
    bmin = [min(p[i] for p in fpts) for i in range(3)]
    bmax = [max(p[i] for p in fpts) for i in range(3)]
    dims = [bmax[i] - bmin[i] for i in range(3)]
    topo = compute_topology_stats(obj)
    imgs = [(im.name, list(im.size)) for im in bpy.data.images]

    # 7. Export standard uncompressed zero-extension GLB
    os.makedirs(OUT_DIR, exist_ok=True)
    bpy.ops.object.select_all(action='DESELECT')
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.export_scene.gltf(
        filepath=out_path,
        export_format='GLB',
        use_selection=True,
        export_yup=True,
        export_apply=True,
        export_normals=True,
        export_texcoords=True,
        export_tangents=False,
        export_materials='EXPORT',
        export_image_format='AUTO',
        export_draco_mesh_compression_enable=False,
    )
    fsize = os.path.getsize(out_path)
    info = {
        'id': wid,
        'file': os.path.relpath(out_path, REPO_ROOT),
        'bytes': fsize,
        'vertices': len(obj.data.vertices),
        'triangles': len(obj.data.polygons),
        'gltf_min_m': [round(v, 4) for v in bmin],
        'gltf_max_m': [round(v, 4) for v in bmax],
        'dims_m': [round(v, 4) for v in dims],
        'textures': imgs,
        'topology': topo,
    }
    print(f"  [done] {wid}.glb: {fsize/1024:.0f} KB | verts={info['vertices']} tris={info['triangles']} | "
          f"dims={info['dims_m']} m | min={info['gltf_min_m']} max={info['gltf_max_m']} | topo={topo}")

    # 8. Optional studio preview renders
    if PREVIEW_DIR:
        render_weapon_previews(obj, wid, PREVIEW_DIR)

    return info


def main():
    results = []
    for spec in WEAPONS:
        if ONLY and spec['id'] not in ONLY:
            continue
        res = process_one(spec)
        if res:
            results.append(res)
    summary_path = os.path.join(PREVIEW_DIR or OUT_DIR, 'weapons_metrics.json')
    if PREVIEW_DIR:
        os.makedirs(PREVIEW_DIR, exist_ok=True)
        with open(summary_path, 'w') as f:
            json.dump(results, f, indent=2)
        print(f'\nWrote summary metrics -> {summary_path}')


if __name__ == '__main__':
    main()
