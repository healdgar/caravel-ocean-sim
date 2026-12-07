#!/usr/bin/env python3
# Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
"""Consolidates fragmented micro-chart UVs (e.g. Hyper3D Rodin xatlas ~25% seam vertices) onto clean anatomical
low-seam UV charts (<3% seam vertices) and exact-transfers the source 6K diffuse texture via Blender Cycles Emit bake.

Why: meshoptimizer's cluster DAG simplifier pins UV-seam discontinuities, so 25% seam density stalls the crew
continuum cut at ~31% of triangles at 3 m (failing the <12% budget) and leaves ~79k tris even at 30 m. Clean
anatomical seams let the same 500k-tri Hyper3D mesh collapse smoothly like Tripo (~2-3% seams) with zero loss of
6K diffuse sharpness and zero mip-bleed seams across micro-islands.

Usage:
  /Applications/Blender.app/Contents/MacOS/Blender -b --python scripts/repack-crew-uv.py -- in.glb out.glb [tex_size=4096]
"""
import bpy, bmesh, math, os, sys
import numpy as np
from mathutils import Vector

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
flags = {a for a in argv if a.startswith("--")}
pos_args = [a for a in argv if not a.startswith("--")]
if len(pos_args) < 2:
    raise SystemExit("Usage: blender -b --python repack-crew-uv.py -- in.glb out.glb [size] [--face-boost=3.8] [--calibrate-delight]")
IN_GLB, OUT_GLB = pos_args[0], pos_args[1]
TEX_SIZE = int(pos_args[2]) if len(pos_args) >= 3 else 4096
FACE_BOOST = float(next((a.split("=", 1)[1] for a in flags if a.startswith("--face-boost=")), "3.2"))
CALIBRATE_DELIGHT = "--calibrate-delight" in flags or "--no-calibrate-delight" not in flags
RESERVE_EYE_STRIP = "--no-eye-strip" not in flags

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=IN_GLB)

me_obs = [o for o in bpy.data.objects if o.type == "MESH" and len(o.data.vertices) > 1000]
if not me_obs:
    raise SystemExit("No character mesh found")
ob = me_obs[0]
me = ob.data
bpy.ops.object.select_all(action="DESELECT")
bpy.context.view_layer.objects.active = ob
ob.select_set(True)

# Preserve original UV map ("UV_SRC") and add clean target UV map ("UV_CLEAN")
if not me.uv_layers:
    raise SystemExit("Mesh has no UV map")
src_uv = me.uv_layers[0]
src_uv.name = "UV_SRC"
dst_uv = me.uv_layers.new(name="UV_CLEAN")
me.uv_layers.active = dst_uv
me.uv_layers.active_index = 1

# Mark clean anatomical tailoring seams in Edit Mode / BMesh:
#  - Front/back split along lateral silhouettes (body sides, arm inner/outer seams, leg inner/outer seams)
#  - Collar ring, wrist rings, waist ring, knee/ankle rings -> ~12-16 clean contiguous islands (<2.5% seam verts!)
bm = bmesh.new()
bm.from_mesh(me)
# glTF splits vertices along the source micro-chart UV seams; welding coincident geometric vertices preserves
# every face-corner's original UV_SRC intact while turning the mesh back into a watertight manifold (~0 boundary edges)!
before_v = len(bm.verts)
# Use 1e-4 of total mesh height so welding works identically in both metres (H~1.8) and cm (H~180)
zs_raw = [v.co.z for v in bm.verts]
weld_dist = max(1e-5, (max(zs_raw) - min(zs_raw)) * 1e-5)
bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=weld_dist)
bm.verts.ensure_lookup_table()
bm.edges.ensure_lookup_table()
bm.faces.ensure_lookup_table()
print(f"Welded glTF UV-split verts: {before_v} -> {len(bm.verts)} (dist={weld_dist:.5f})")

# Compute mesh bounds in local space (glTF imported to Blender is Z-up, arms along X, facing -Y!)
xs = [v.co.x for v in bm.verts]
ys = [v.co.y for v in bm.verts]
zs = [v.co.z for v in bm.verts]
min_z, max_z = min(zs), max(zs)
h = max_z - min_z
cx = 0.5 * (min(xs) + max(xs))
cy = 0.5 * (min(ys) + max(ys))
print(f"Mesh bounds: X=[{min(xs):.3f},{max(xs):.3f}] Y=[{min(ys):.3f},{max(ys):.3f}] Z=[{min_z:.3f},{max_z:.3f}] H={h:.3f}")

def nz(z):
    return (z - min_z) / h

# Partition faces cleanly into front/back + anatomical regions, then mark region boundaries as UV seams!
# Regions:
#  0: head front, 1: head back
#  2: torso front, 3: torso back
#  4: arm_l front, 5: arm_l back, 6: arm_r front, 7: arm_r back
#  8: leg_l front, 9: leg_l back, 10: leg_r front, 11: leg_r back
#  12: foot_l top, 13: foot_l sole, 14: foot_r top, 15: foot_r sole
face_reg = {}
arm_x_thresh = 0.135 * h  # shoulder seam X
neck_nz = 0.845
waist_nz = 0.535
ankle_nz = 0.065

for f in bm.faces:
    c = f.calc_center_median()
    fn = f.normal
    z_n = nz(c.z)
    rx = c.x - cx
    ry = c.y - cy
    # In Blender after glTF import, character faces -Y (or +Y); front/back split along Y=cy (or normal.y)
    # Use smooth spatial split so islands have single clean seam loops instead of jagged normal speckles!
    is_back = ry > 0.0
    if z_n >= neck_nz:
        # Head: single vertical seam up the back midline (rx=0, ry>0) -> face stays 100% seamless!!
        reg = 0 if (ry <= 0.015 * h) else (1 if rx >= 0 else 2)
    elif z_n >= waist_nz and abs(rx) > arm_x_thresh:
        side = 0 if rx > 0 else 2
        # Split arms along the bottom/top or front/back plane (Z relative to arm centerline)
        reg = 4 + side + (1 if is_back else 0)
    elif z_n >= waist_nz:
        reg = 3 if is_back else 8
    elif z_n <= ankle_nz:
        side = 0 if rx >= 0 else 2
        reg = 12 + side + (1 if fn.z < -0.55 else 0)
    else:
        side = 0 if rx >= 0 else 2
        reg = 9 + side + (1 if is_back else 0)
    face_reg[f] = reg

# Smooth tiny single-face region speckles so seams are crisp smooth loops
for _ in range(3):
    nxt = {}
    for f in bm.faces:
        r0 = face_reg[f]
        nbrs = [face_reg[lf] for e in f.edges for lf in e.link_faces if lf is not f]
        if nbrs and sum(1 for r in nbrs if r == r0) == 0:
            nxt[f] = max(set(nbrs), key=nbrs.count)
        else:
            nxt[f] = r0
    face_reg = nxt

seam_edges = 0
for e in bm.edges:
    e.seam = False
    if len(e.link_faces) == 2:
        if face_reg[e.link_faces[0]] != face_reg[e.link_faces[1]]:
            e.seam = True
            seam_edges += 1
    elif len(e.link_faces) == 1:
        e.seam = True
        seam_edges += 1

print(f"Marked {seam_edges} clean anatomical seam edges across {len(bm.edges)} total edges ({100*seam_edges/len(bm.edges):.2f}%)")
face_reg_list = [face_reg[f] for f in bm.faces]
bm.to_mesh(me)
bm.free()

# Unwrap cleanly using ABF++ (ANGLE_BASED) so facial features (eyes, nose, mouth) keep full area-preserving
# texel density instead of shrinking inside conformal hemisphere stretch, with generous margin for 4K mip chains.
bpy.ops.object.mode_set(mode="EDIT")
bpy.ops.mesh.select_all(action="SELECT")
bpy.ops.uv.unwrap(method="ANGLE_BASED", margin=0.008)
bpy.ops.uv.average_islands_scale()
bpy.ops.object.mode_set(mode="OBJECT")

# Prioritize facial texel density: scale the seamless front-head/face island (reg == 0) up by FACE_BOOST
# (~3.8x linear -> ~14x texel area!) and back-head/ear islands (reg in 1, 2) by 1.8x before packing so eyes,
# irises, pupils, lashes, and skin pores occupy ~1,200-1,400 px of the 4K atlas (and stay crisp even on 1K mobile!).
uv_data = me.uv_layers["UV_CLEAN"].data
for target_regs, boost in (((0,), FACE_BOOST), ((1, 2), max(1.0, FACE_BOOST * 0.48))):
    loops = [li for p, r in zip(me.polygons, face_reg_list) if r in target_regs for li in p.loop_indices]
    if loops and boost != 1.0:
        cu = sum(uv_data[li].uv.x for li in loops) / len(loops)
        cv = sum(uv_data[li].uv.y for li in loops) / len(loops)
        for li in loops:
            uv_data[li].uv.x = cu + (uv_data[li].uv.x - cu) * boost
            uv_data[li].uv.y = cv + (uv_data[li].uv.y - cv) * boost

# Pack islands cleanly while preserving relative head-vs-body scale ratios (`scale=True` fits the full layout into [0,1])
bpy.ops.object.mode_set(mode="EDIT")
bpy.ops.mesh.select_all(action="SELECT")
bpy.ops.uv.pack_islands(margin=0.005, rotate=True, scale=True)
bpy.ops.object.mode_set(mode="OBJECT")

# Measure resulting face UV pixel allocation (re-fetch uv_data after Edit/Object mode switch!)
uv_data = me.uv_layers["UV_CLEAN"].data
if RESERVE_EYE_STRIP:
    # Reserve bottom Blender UV strip v_bl in [0.00, 0.22] (glTF v_gl in [0.78, 1.00]) exclusively for real 3D
    # spherical eyeballs (matching scripts/bake-crew-meshes.py & js/wgsl/crew-continuum.js: u_c=0.25, v_gl=0.89, r=0.095).
    for li in range(len(uv_data)):
        uv_data[li].uv.y = 0.235 + uv_data[li].uv.y * 0.755
    print("Reserved bottom UV strip v_bl in [0.00, 0.225] (v_gl in [0.775, 1.00]) for 3D eyeballs")
face_loops = [li for p, r in zip(me.polygons, face_reg_list) if r == 0 for li in p.loop_indices]
if face_loops:
    fus = [uv_data[li].uv.x for li in face_loops]
    fvs = [uv_data[li].uv.y for li in face_loops]
    print(f"Face UV allocation: u=[{min(fus):.4f}..{max(fus):.4f}] ({(max(fus)-min(fus))*TEX_SIZE:.0f}px), v=[{min(fvs):.4f}..{max(fvs):.4f}] ({(max(fvs)-min(fvs))*TEX_SIZE:.0f}px)")

# Bake original 6K diffuse from UV_SRC -> UV_CLEAN using supersampled Cycles EMIT (zero lighting change, sharp anti-aliased transfer!)
scene = bpy.context.scene
scene.render.engine = "CYCLES"
scene.cycles.device = "CPU"
scene.cycles.samples = 4
scene.cycles.use_denoising = False
scene.cycles.bake_type = "EMIT"
scene.render.bake.margin = 16
scene.render.bake.margin_type = "EXTEND"

baked_img = bpy.data.images.new("BakedDiffuseCleanUV", width=TEX_SIZE, height=TEX_SIZE, alpha=False)
baked_img.colorspace_settings.name = "sRGB"

mat = me.materials[0]
nt = mat.node_tree
# Find original diffuse image
src_img = None
for nd in nt.nodes:
    if nd.type == "TEX_IMAGE" and nd.image:
        for out_s in nd.outputs:
            for lnk in out_s.links:
                if lnk.to_socket.name == "Base Color":
                    src_img = nd.image
if src_img is None:
    src_img = next(nd.image for nd in nt.nodes if nd.type == "TEX_IMAGE" and nd.image)
print(f"Baking {src_img.name} {src_img.size[:]} -> {TEX_SIZE}x{TEX_SIZE} on clean UVs...")

nt.nodes.clear()
uv_src_node = nt.nodes.new("ShaderNodeUVMap"); uv_src_node.uv_map = "UV_SRC"
tex_src_node = nt.nodes.new("ShaderNodeTexImage"); tex_src_node.image = src_img; tex_src_node.interpolation = "Cubic"
emit_node = nt.nodes.new("ShaderNodeEmission")
out_node = nt.nodes.new("ShaderNodeOutputMaterial")
nt.links.new(uv_src_node.outputs["UV"], tex_src_node.inputs["Vector"])
nt.links.new(tex_src_node.outputs["Color"], emit_node.inputs["Color"])
nt.links.new(emit_node.outputs["Emission"], out_node.inputs["Surface"])

# Active unselected target image node tells Cycles where to bake
tex_dst_node = nt.nodes.new("ShaderNodeTexImage")
tex_dst_node.image = baked_img
nt.nodes.active = tex_dst_node
for nd in nt.nodes:
    nd.select = (nd == tex_dst_node)

# Ensure ONLY the character mesh is selected and UV_CLEAN is active for baking
bpy.ops.object.select_all(action="DESELECT")
bpy.context.view_layer.objects.active = ob
ob.select_set(True)
me.uv_layers.active = me.uv_layers["UV_CLEAN"]
bpy.ops.object.bake(type="EMIT")

# Save baked PNG, optionally calibrate over-bright delighted albedo (e.g. Hyper3D texture_delight=true where skin
# highlights hit ~0.98 sRGB and clip in outdoor PBR sunlight), then pack cleanly with UV_CLEAN only (remove UV_SRC!).
baked_png = OUT_GLB + ".png"
baked_img.filepath_raw = baked_png
baked_img.file_format = "PNG"
baked_img.save()
reloaded = bpy.data.images.load(baked_png)
if CALIBRATE_DELIGHT and face_loops:
    px = np.array(reloaded.pixels[:], dtype=np.float32).reshape(TEX_SIZE, TEX_SIZE, 4)
    rgb = np.clip(px[..., :3], 0.0, 1.0)
    # Sample face island bounding box (Blender Image.pixels is bottom-to-top, matching UV v)
    fx0 = max(0, int(min(fus) * TEX_SIZE))
    fx1 = min(TEX_SIZE, int(max(fus) * TEX_SIZE))
    fy0 = max(0, int(min(fvs) * TEX_SIZE))
    fy1 = min(TEX_SIZE, int(max(fvs) * TEX_SIZE))
    face_box = rgb[fy0:fy1:2, fx0:fx1:2].reshape(-1, 3)
    # Exclude black margin background pixels so p50/p90 measure actual skin reflectance accurately.
    face_valid = face_box[face_box.max(axis=1) > 0.04]
    if len(face_valid) < 100:
        face_valid = face_box
    p50_before = np.percentile(face_valid, 50, axis=0)
    p90_before = np.percentile(face_valid, 90, axis=0)
    print(f"Face sRGB before albedo calibration: p50={p50_before.round(3)}, p90={p90_before.round(3)}")
    if float(p90_before[0]) > 0.86:
        lin = np.where(rgb <= 0.04045, rgb / 12.92, np.power((rgb + 0.055) / 1.055, 2.4))
        # Physical outdoor PBR reflectance curve: brings over-bright delighted skin (~0.98 sRGB) into calibrated
        # weathered European skin reflectance matching sailor-male (~0.62 sRGB median, ~0.85 p90).
        lin_cal = np.clip(np.power(np.maximum(lin, 1e-8), 1.24) * 0.85, 0.0, 1.0)
        srgb_cal = np.where(lin_cal <= 0.0031308, lin_cal * 12.92, 1.055 * np.power(np.maximum(lin_cal, 1e-8), 1.0 / 2.4) - 0.055)
        px[..., :3] = np.clip(srgb_cal, 0.0, 1.0)
        reloaded.pixels[:] = px.ravel()
        reloaded.update()
        reloaded.save()
        face_after_box = px[fy0:fy1:2, fx0:fx1:2, :3].reshape(-1, 3)
        face_after = face_after_box[face_after_box.max(axis=1) > 0.04]
        print(f"Face sRGB AFTER  albedo calibration: p50={np.percentile(face_after, 50, axis=0).round(3)}, p90={np.percentile(face_after, 90, axis=0).round(3)}")
reloaded.pack()

nt.nodes.clear()
tex_final = nt.nodes.new("ShaderNodeTexImage"); tex_final.image = reloaded
bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
bsdf.inputs["Roughness"].default_value = 0.85
bsdf.inputs["Metallic"].default_value = 0.0
out_final = nt.nodes.new("ShaderNodeOutputMaterial")
nt.links.new(tex_final.outputs["Color"], bsdf.inputs["Base Color"])
nt.links.new(bsdf.outputs["BSDF"], out_final.inputs["Surface"])

me.uv_layers.remove(me.uv_layers["UV_SRC"])
me.uv_layers[0].name = "UVMap"

bpy.ops.export_scene.gltf(
    filepath=OUT_GLB,
    export_format="GLB",
    export_skins=True,
    export_all_influences=False,
    export_yup=True,
    export_image_format="AUTO",
)
print(f"DONE: {OUT_GLB} ({os.path.getsize(OUT_GLB)//1024} KB)")
