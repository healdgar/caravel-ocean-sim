import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const ROOT = path.resolve(import.meta.dirname, '..');

function runPy(code, args = []) {
  return execFileSync('python3', ['-c', code, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
}

test('nano_banana_pbr core: OpenGL normal flip, hex snapping, depth cleanup, seamless wrap, alpha bleed', () => {
  const out = runPy(`
import json, sys, pathlib
import numpy as np
sys.path.insert(0, str(pathlib.Path("scripts").resolve()))
from nano_banana_pbr import (
    DEFAULT_MODEL, NanoBananaRequest,
    convert_camera_normal_to_opengl, snap_palette_hex,
    clean_depth_map, make_seamless_tile, bleed_rgba_cutout,
)

# 1. Camera-space normal flip: R=(1-nx)/2 => R=0 means nx=+1 => OpenGL R should be near 255
cam = np.zeros((8, 8, 3), dtype=np.uint8)
cam[..., 0] = 0     # nx = +1 in NB3 camera space
cam[..., 1] = 128   # ny = 0
cam[..., 2] = 220   # nz > 0
ogl = convert_camera_normal_to_opengl(cam, invert_r=True, z_floor=0.25)
assert int(ogl[4, 4, 0]) > 220, f"expected +X OpenGL R>220, got {ogl[4,4]}"
vec = (ogl.astype(np.float32) / 255.0) * 2.0 - 1.0
lens = np.linalg.norm(vec, axis=-1)
assert float(np.max(np.abs(lens - 1.0))) < 0.03, f"normals not unit length: {lens.min()}..{lens.max()}"

# Neutral #8080FF stays neutral
flat = np.full((4, 4, 3), [128, 128, 255], dtype=np.uint8)
flat_ogl = convert_camera_normal_to_opengl(flat, invert_r=True)
assert abs(int(flat_ogl[0, 0, 0]) - 128) <= 2 and abs(int(flat_ogl[0, 0, 1]) - 128) <= 2 and int(flat_ogl[0, 0, 2]) >= 253

# 2. Exact hex palette snapping with drift + edge AA
pal = {"bg": "#000000", "skin": "#FFCC66", "shirt": "#0066FF"}
noisy = np.zeros((16, 16, 3), dtype=np.uint8)
noisy[:, :8] = [250, 198, 108]  # slightly drifted skin
noisy[:, 8:] = [8, 98, 245]     # slightly drifted shirt
idx, snapped = snap_palette_hex(noisy, pal)
assert np.all(idx[:, :8] == 1) and np.all(idx[:, 8:] == 2)
assert tuple(snapped[0, 0]) == (255, 204, 102)
assert tuple(snapped[0, 12]) == (0, 102, 255)

# 3. Depth discontinuity spike removal + silhouette rim cleanup
dep = np.zeros((32, 32), dtype=np.uint8)
alpha = np.zeros((32, 32), dtype=np.uint8)
alpha[8:24, 8:24] = 255
for y in range(8, 24):
    dep[y, 8:24] = int(60 + (y - 8) * 10)  # smooth 60..210 ramp inside silhouette
dep[16, 16] = 255  # isolated flying-pixel spike on a 140 neighborhood
dep[23, 8:24] = 0  # silhouette spill on bottom high-depth rim (interior row 22 is 200)
cleaned = clean_depth_map(dep, alpha_mask=alpha, erode_px=1)
assert int(cleaned[0, 0]) == 0, "background must remain zero"
assert abs(int(cleaned[16, 16]) - int(cleaned[16, 15])) <= 4, f"spike not removed: {cleaned[16,16]} vs {cleaned[16,15]}"
assert int(cleaned[23, 16]) > 180, f"rim spill should be filled from interior row 22, got {cleaned[23,16]}"

# 4. Seamless tile continuity across left/right and top/bottom wrap boundaries
grad = np.zeros((64, 64, 3), dtype=np.uint8)
for y in range(64):
    for x in range(64):
        grad[y, x] = [x * 4, y * 4, 128]
tile = make_seamless_tile(grad, size=64, border_blend=0.18)
lr_diff = float(np.mean(np.abs(tile[:, 0].astype(np.float32) - tile[:, -1].astype(np.float32))))
tb_diff = float(np.mean(np.abs(tile[0, :].astype(np.float32) - tile[-1, :].astype(np.float32))))
assert lr_diff < 5.0 and tb_diff < 5.0, f"seam diff too large: lr={lr_diff}, tb={tb_diff}"

# 5. Alpha cutout RGB edge-bleed eliminates black border fringes
leaf = np.zeros((32, 32, 4), dtype=np.uint8)
leaf[8:24, 8:24] = [62, 130, 48, 255]
bled = bleed_rgba_cutout(leaf)
assert int(bled[0, 0, 3]) == 0, "alpha must stay 0 outside leaf"
assert tuple(bled[0, 0, :3]) == (62, 130, 48), f"expected bled leaf green, got {bled[0,0,:3]}"

# 6. Request envelope enforces gemini-nano-banana-3 + lossless PNG + high thinking
req = NanoBananaRequest(prompt="test", transparent_background=True)
payload = req.build_rest_payload()
assert payload["model"] == DEFAULT_MODEL == "gemini-nano-banana-3"
assert payload["generation_config"]["thinking_level"] == "high"
assert payload["input"][0]["type"] == "user_input"
assert payload["stream"] is False
assert payload["response_format"]["mime_type"] == "image/png"
assert payload["response_format"]["background"] == "transparent"
print(json.dumps({"ok": True, "lrDiff": round(lr_diff, 3), "tbDiff": round(tb_diff, 3)}))
`);
  const parsed = JSON.parse(out.trim());
  assert.equal(parsed.ok, true);
});

test('Pipeline 1 (crew masks): 6-view turnaround render, hex snap, z-buffer back-projection & _REGION write', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nb3-crew-test-'));
  try {
    const out = runPy(`
import json, pathlib, struct, subprocess, sys
import numpy as np
from PIL import Image

sys.path.insert(0, str(pathlib.Path("scripts").resolve()))
import importlib.util
spec = importlib.util.spec_from_file_location("crew_masks", "scripts/nano-banana-crew-masks.py")
cm = importlib.util.module_from_spec(spec)
sys.modules["crew_masks"] = cm
spec.loader.exec_module(cm)

tmp = pathlib.Path(sys.argv[1])

def make_box(cx, cy, cz, hx, hy, hz):
    verts = np.array([
        [cx-hx, cy-hy, cz-hz], [cx+hx, cy-hy, cz-hz], [cx+hx, cy+hy, cz-hz], [cx-hx, cy+hy, cz-hz],
        [cx-hx, cy-hy, cz+hz], [cx+hx, cy-hy, cz+hz], [cx+hx, cy+hy, cz+hz], [cx-hx, cy+hy, cz+hz],
    ], dtype=np.float32)
    # Outward-wound triangles
    faces = np.array([
        [4,5,6],[4,6,7], # +Z front
        [1,0,3],[1,3,2], # -Z back
        [0,4,7],[0,7,3], # -X left
        [5,1,2],[5,2,6], # +X right
        [3,7,6],[3,6,2], # +Y top
        [0,1,5],[0,5,4], # -Y bottom
    ], dtype=np.uint32)
    return verts, faces

parts = [
    ("head",     (0.0, 1.62, 0.0, 0.11, 0.12, 0.11), cm.SKIN),
    ("torso",    (0.0, 1.18, 0.0, 0.22, 0.26, 0.13), cm.SHIRT),
    ("belt",     (0.0, 0.87, 0.0, 0.23, 0.04, 0.14), cm.PAINT),
    ("trousers", (0.0, 0.44, 0.0, 0.18, 0.38, 0.12), cm.TROUSERS),
]
P_list, F_list, expected_reg = [], [], []
v_off = 0
for name, box, reg in parts:
    v, f = make_box(*box)
    P_list.append(v)
    F_list.append(f + v_off)
    expected_reg.append(np.full(len(v), reg, dtype=np.uint8))
    v_off += len(v)

P = np.vstack(P_list).astype(np.float32)
F = np.vstack(F_list).astype(np.uint32)
expected = np.concatenate(expected_reg)
UV = np.zeros((len(P), 2), dtype=np.float32)
REG_INIT = np.zeros((len(P), 4), dtype=np.uint8)

# Build minimal valid GLB with POSITION, TEXCOORD_0, _REGION, indices
bin_chunks = [P.tobytes(), UV.tobytes(), REG_INIT.tobytes(), F.ravel().tobytes()]
offsets = []
cur = 0
for ch in bin_chunks:
    offsets.append((cur, len(ch)))
    cur += len(ch)
bin_blob = b"".join(bin_chunks)
pad_b = (-len(bin_blob)) % 4
bin_blob += b"\\x00" * pad_b

doc = {
    "asset": {"version": "2.0"},
    "buffers": [{"byteLength": len(bin_blob)}],
    "bufferViews": [
        {"buffer": 0, "byteOffset": offsets[0][0], "byteLength": offsets[0][1]},
        {"buffer": 0, "byteOffset": offsets[1][0], "byteLength": offsets[1][1]},
        {"buffer": 0, "byteOffset": offsets[2][0], "byteLength": offsets[2][1]},
        {"buffer": 0, "byteOffset": offsets[3][0], "byteLength": offsets[3][1]},
    ],
    "accessors": [
        {"bufferView": 0, "componentType": 5126, "count": len(P), "type": "VEC3"},
        {"bufferView": 1, "componentType": 5126, "count": len(P), "type": "VEC2"},
        {"bufferView": 2, "componentType": 5121, "count": len(P), "type": "VEC4"},
        {"bufferView": 3, "componentType": 5125, "count": F.size, "type": "SCALAR"},
    ],
    "meshes": [{"primitives": [{"attributes": {"POSITION": 0, "TEXCOORD_0": 1, "_REGION": 2}, "indices": 3}]}],
}
j_bytes = json.dumps(doc).encode("utf-8")
j_bytes += b" " * ((-len(j_bytes)) % 4)
total = 12 + 8 + len(j_bytes) + 8 + len(bin_blob)
glb_path = tmp / "synthetic_crew.glb"
glb_path.write_bytes(
    b"glTF" + struct.pack("<III", 2, total, len(j_bytes)) + b"JSON" + j_bytes
    + struct.pack("<I", len(bin_blob)) + b"BIN\\x00" + bin_blob
)

# Synthesize an exact 3x2 semantic mask sheet using the same cameras & palette hexes
mesh = cm.read_glb_mesh(glb_path)
cams = cm.build_turnaround_cameras(mesh["positions"])
reg_to_hex = {
    cm.SKIN: cm.CREW_MASK_PALETTE["skin"],
    cm.SHIRT: cm.CREW_MASK_PALETTE["shirt"],
    cm.PAINT: cm.CREW_MASK_PALETTE["leather_trim"],
    cm.TROUSERS: cm.CREW_MASK_PALETTE["trousers"],
}
# Paint vertex colors into a tiny UV texture per part so render_ortho_view produces an exact mask sheet
tile = 128
sheet = Image.new("RGB", (tile * 3, tile * 2), (0, 0, 0))
# Rasterize flat region colors per box via project + simple painters on our 4 boxes
part_hex = [cm.CREW_MASK_PALETTE["skin"], cm.CREW_MASK_PALETTE["shirt"], cm.CREW_MASK_PALETTE["leather_trim"], cm.CREW_MASK_PALETTE["trousers"]]
for idx, cam in enumerate(cams):
    # Encode per-vertex flat color into an 8x4 palette texture (u in [0.1, 0.35, 0.6, 0.85] avoids 1.0 % 1.0 wrap)
    uv_pal = np.zeros((len(P), 2), dtype=np.float32)
    pal_tex = np.zeros((4, 8, 3), dtype=np.uint8)
    for pi, hx in enumerate(part_hex):
        pal_tex[:, pi*2:(pi+1)*2] = cm.hex_to_rgb(hx)
        uv_pal[pi*8:(pi+1)*8, 0] = (pi * 2 + 0.5) / 7.0
    rgb, _ = cm.render_ortho_view(mesh["positions"], np.zeros_like(mesh["normals"]), uv_pal, mesh["faces"], pal_tex, cam, tile_size=tile)
    # Remove studio shading factor (0.72) back to crisp palette colors with minor noise to test snapping
    rgb_bright = np.clip(rgb.astype(np.float32) / 0.72, 0, 255).astype(np.uint8)
    r, c = divmod(idx, 3)
    sheet.paste(Image.fromarray(rgb_bright, mode="RGB"), (c * tile, r * tile))

mask_sheet_path = tmp / "fake_nb3_mask.png"
sheet.save(mask_sheet_path, format="PNG")

out_dir = tmp / "out"
res = subprocess.run(
    [sys.executable, "scripts/nano-banana-crew-masks.py", str(glb_path), "--out", str(out_dir),
     "--tile-size", str(tile), "--from-sheet", str(mask_sheet_path), "--write"],
    check=True, capture_output=True, text=True,
)
summary = json.loads(res.stdout)
mesh_after = cm.read_glb_mesh(glb_path)
written_regions = mesh_after["region_info"][0][:, 0]
acc = float((written_regions == expected).mean())
assert acc >= 0.90, f"expected >=90% region back-projection accuracy, got {acc:.3f}: {written_regions} vs {expected}"
assert summary["wroteGlb"] is True
print(json.dumps({"ok": True, "accuracy": round(acc, 4), "seenRatio": summary["seenRatio"]}))
`, [tmpDir]);
    const parsed = JSON.parse(out.trim());
    assert.equal(parsed.ok, true);
    assert.ok(parsed.accuracy >= 0.9, `accuracy=${parsed.accuracy}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Pipeline 2 (land PBR+POM): 2x2 sheet decode, seamless tile, and 18-layer 256x4608 atlas hot-swap', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nb3-land-test-'));
  try {
    const out = runPy(`
import json, pathlib, subprocess, sys
import numpy as np
from PIL import Image

tmp = pathlib.Path(sys.argv[1])
# Build synthetic 2x2 Nano Banana 3 sheet (512x512 -> four 256x256 quadrants)
sheet = np.zeros((512, 512, 3), dtype=np.uint8)
sheet[:256, :256] = [180, 160, 130]        # TL: de-lit limestone albedo
sheet[:256, 256:] = [20, 128, 220]         # TR: camera-space normal (R=20 => +X slope in OpenGL)
sheet[256:, :256] = [200, 200, 200]        # BL: height plateau
sheet[300:360, 60:120] = [40, 40, 40]      # recessed mortar groove
sheet[256:, 256:] = [190, 190, 190]        # BR: roughness
sheet_path = tmp / "calcada_2x2.png"
Image.fromarray(sheet, mode="RGB").save(sheet_path, format="PNG")

# Seed a fake 256x4608 existing atlas filled with sentinel value 77 so we verify untouched kinds stay intact
atlas_path = tmp / "land-materials-pbr.png"
sentinel = np.full((256 * 18, 256, 4), 77, dtype=np.uint8)
Image.fromarray(sentinel, mode="RGBA").save(atlas_path, format="PNG")

out_dir = tmp / "out"
res = subprocess.run(
    [sys.executable, "scripts/nano-banana-land-pbr.py",
     "--from-sheet", str(sheet_path), "--kind", "16", "--size", "256",
     "--out", str(out_dir), "--update-atlas", "--atlas-path", str(atlas_path)],
    check=True, capture_output=True, text=True,
)
summary = json.loads(res.stdout)
atlas = np.asarray(Image.open(atlas_path).convert("RGBA"), dtype=np.uint8)
assert atlas.shape == (256 * 18, 256, 4), f"bad atlas shape {atlas.shape}"

# Kind 16 -> m = 6 -> layers 12 (albedo+rough) and 13 (normal+ao)
layer_even = atlas[12 * 256 : 13 * 256]
layer_odd = atlas[13 * 256 : 14 * 256]
assert abs(float(layer_even[..., 0].mean()) - 180.0) < 12.0, "albedo R mismatch"
assert abs(float(layer_even[..., 3].mean()) - 190.0) < 5.0, "roughness A mismatch"
assert float(layer_odd[..., 0].mean()) > 190.0, f"expected flipped OpenGL +X normal R>190, got {layer_odd[...,0].mean()}"
assert int(layer_odd[..., 2].min()) >= 128, "OpenGL normal Z must be positive"
# Kind 10 (layer 0) must remain untouched sentinel 77
assert np.all(atlas[0:256] == 77), "untouched kind10 layer was modified!"
print(json.dumps({"ok": True, "material": summary["material"]}))
`, [tmpDir]);
    const parsed = JSON.parse(out.trim());
    assert.equal(parsed.ok, true);
    assert.equal(parsed.material, 'kind16_calcada_cobble');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Pipeline 3 (botanical PBR): seamless bark 6-channel + leaf cutout alpha bleed, venation & thickness', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nb3-botanical-test-'));
  try {
    const out = runPy(`
import json, pathlib, subprocess, sys
import numpy as np
from PIL import Image

tmp = pathlib.Path(sys.argv[1])

# 1. Bark 2x2 test
bark_sheet = np.zeros((512, 512, 3), dtype=np.uint8)
bark_sheet[:256, :256] = [145, 138, 128]
bark_sheet[:256, 256:] = [128, 128, 255]
bark_sheet[256:, :256] = [180, 180, 180]
bark_sheet[256:, 100:130] = [40, 40, 40]
bark_sheet[256:, 256:] = [210, 210, 210]
bark_sheet_path = tmp / "birch_bark_2x2.png"
Image.fromarray(bark_sheet, mode="RGB").save(bark_sheet_path, format="PNG")

bark_out = tmp / "birch"
subprocess.run(
    [sys.executable, "scripts/nano-banana-botanical-pbr.py",
     "--species", "birch", "--surface", "bark", "--size", "256",
     "--from-sheet", str(bark_sheet_path), "--out", str(bark_out)],
    check=True, capture_output=True, text=True,
)
for ch in ("albedo", "normal", "roughness", "height", "ao", "specular"):
    assert (bark_out / f"bark_{ch}.png").is_file(), f"missing bark_{ch}.png"

# 2. Leaf 2x2 + exact alpha_ref preservation + RGB edge bleed + thickness map
alpha_ref = np.zeros((256, 256, 4), dtype=np.uint8)
alpha_ref[64:192, 48:208] = [80, 140, 52, 255]
alpha_ref_path = tmp / "olive_alpha_ref.png"
Image.fromarray(alpha_ref, mode="RGBA").save(alpha_ref_path, format="PNG")

leaf_sheet = np.zeros((512, 512, 3), dtype=np.uint8)
leaf_sheet[64:192, 48:208] = [86, 138, 62]               # TL: leaf albedo on black BG
leaf_sheet[64:192, 256+48:256+208] = [128, 150, 240]     # TR: venation normal
leaf_sheet[256+64:256+192, 48:208] = [210, 210, 210]     # BL: translucent lamina
leaf_sheet[256+124:256+132, 48:208] = [50, 50, 50]       # thicker midrib
leaf_sheet[256+64:256+192, 256+48:256+208] = [110, 110, 110] # BR: waxy cuticle roughness
leaf_sheet_path = tmp / "olive_leaf_2x2.png"
Image.fromarray(leaf_sheet, mode="RGB").save(leaf_sheet_path, format="PNG")

leaf_out = tmp / "olive"
subprocess.run(
    [sys.executable, "scripts/nano-banana-botanical-pbr.py",
     "--species", "olive", "--surface", "leaf", "--size", "256",
     "--from-sheet", str(leaf_sheet_path), "--alpha-ref", str(alpha_ref_path), "--out", str(leaf_out)],
    check=True, capture_output=True, text=True,
)
for ch in ("albedo", "normal", "roughness", "height", "ao", "specular", "thickness"):
    assert (leaf_out / f"foliage_{ch}.png").is_file(), f"missing foliage_{ch}.png"

leaf_alb = np.asarray(Image.open(leaf_out / "foliage_albedo.png").convert("RGBA"), dtype=np.uint8)
assert int(leaf_alb[0, 0, 3]) == 0 and int(leaf_alb[0, 0, 1]) > 100, f"expected bled green in transparent corner, got {leaf_alb[0,0]}"
assert int(leaf_alb[128, 128, 3]) == 255
leaf_nrm = np.asarray(Image.open(leaf_out / "foliage_normal.png").convert("RGB"), dtype=np.uint8)
assert tuple(leaf_nrm[0, 0]) == (128, 128, 255), f"expected neutral normal outside leaf, got {leaf_nrm[0,0]}"
leaf_thick = np.asarray(Image.open(leaf_out / "foliage_thickness.png").convert("L"), dtype=np.uint8)
assert int(leaf_thick[90, 128]) > int(leaf_thick[128, 128]), "inter-vein lamina should be more translucent than thick midrib"
print(json.dumps({"ok": True, "lamina": int(leaf_thick[90, 128]), "midrib": int(leaf_thick[128, 128])}))
`, [tmpDir]);
    const parsed = JSON.parse(out.trim());
    assert.equal(parsed.ok, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Dry-run validation across all 3 pipelines (zero API cost)', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nb3-dryrun-test-'));
  try {
    // 1. Land PBR dry-run using existing caravel-oak-albedo.png
    const landOut = execFileSync(
      'python3',
      [
        'scripts/nano-banana-land-pbr.py',
        '--input', 'assets/caravel-oak-albedo.png',
        '--kind', '10',
        '--out', path.join(tmpDir, 'land'),
        '--dry-run',
      ],
      { cwd: ROOT, encoding: 'utf8' },
    );
    const landJson = JSON.parse(landOut);
    assert.equal(landJson.status, 'dry_run');
    assert.equal(landJson.model, 'gemini-nano-banana-3');
    assert.equal(landJson.response_format.mime_type, 'image/png');

    // 2. Botanical dry-run using existing vineyard leaf-albedo.png
    const botOut = execFileSync(
      'python3',
      [
        'scripts/nano-banana-botanical-pbr.py',
        '--species', 'olive',
        '--surface', 'leaf',
        '--input', 'assets/vineyard-continuum/leaf-albedo.png',
        '--out', path.join(tmpDir, 'botanical'),
        '--dry-run',
      ],
      { cwd: ROOT, encoding: 'utf8' },
    );
    const botJson = JSON.parse(botOut);
    assert.equal(botJson.status, 'dry_run');
    assert.equal(botJson.model, 'gemini-nano-banana-3');

    // 3. Crew turnaround dry-run on real captain body.glb when present locally
    const captainGlb = path.join(ROOT, 'assets/crew/continuum/captain/body.glb');
    if (fs.existsSync(captainGlb)) {
      const crewOut = execFileSync(
        'python3',
        [
          'scripts/nano-banana-crew-masks.py',
          captainGlb,
          '--out', path.join(tmpDir, 'captain'),
          '--tile-size', '256',
          '--dry-run',
        ],
        { cwd: ROOT, encoding: 'utf8' },
      );
      const crewJson = JSON.parse(crewOut);
      assert.equal(crewJson.status, 'dry_run');
      assert.equal(crewJson.model, 'gemini-nano-banana-3');
      assert.ok(fs.existsSync(path.join(tmpDir, 'captain/turnaround_6view.png')));
    }

    // 4. Animal PBR dry-run (livestock + sea)
    const animalOut = execFileSync(
      'python3',
      [
        'scripts/nano-banana-animal-pbr.py',
        '--species', 'sheep,dolphin',
        '--out', path.join(tmpDir, 'animal'),
        '--cache-dir', path.join(tmpDir, 'empty-cache'),
        '--dry-run',
      ],
      { cwd: ROOT, encoding: 'utf8' },
    );
    const animalJson = JSON.parse(animalOut);
    assert.equal(animalJson.results.length, 2);
    for (const r of animalJson.results) assert.equal(r.status, 'dry_run');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Pipeline 4 (animal PBR): 2x2 decode, sea UV guide/bleed, installed 1024px maps & WGSL TBDR limits', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nb3-animal-test-'));
  try {
    const out = runPy(`
import json, pathlib, subprocess, sys
import numpy as np
from PIL import Image

tmp = pathlib.Path(sys.argv[1])
sheet = np.zeros((512, 512, 3), dtype=np.uint8)
sheet[:256, :256] = [140, 155, 165]      # TL: de-lit dolphin skin
sheet[:256, 256:] = [230, 128, 225]      # TR: OpenGL tangent-space normal (R=230 => +X right slope)
sheet[256:, :256] = [160, 160, 160]      # BL: relative height
sheet[256:, 256:] = [96, 96, 96]         # BR: wet skin roughness (~0.38)
sheet_path = tmp / "dolphin_2x2.png"
Image.fromarray(sheet, mode="RGB").save(sheet_path, format="PNG")

out_dir = tmp / "dolphin_out"
res = subprocess.run(
    [sys.executable, "scripts/nano-banana-animal-pbr.py",
     "--species", "dolphin", "--size", "256",
     "--from-sheet", str(sheet_path), "--out", str(out_dir)],
    check=True, capture_output=True, text=True,
)
summary = json.loads(res.stdout)["results"][0]
det = np.asarray(Image.open(out_dir / "dolphin_detail.png").convert("RGBA"), dtype=np.uint8)
assert det.shape == (256, 256, 4)
assert float(det[40:100, 40:200, 0].mean()) > 180.0, f"expected OpenGL +X normal R>180, got {det[40:100,40:200,0].mean()}"
assert int(det[..., 2].min()) >= 128, "OpenGL normal Z must stay positive"
assert abs(float(det[40:100, 40:200, 3].mean()) - 96.0) < 4.0, "roughness channel mismatch"

# Verify all 12 installed animal PBR assets exist, are 1024x1024, and carry valid OpenGL normals + non-zero roughness
asset_dir = pathlib.Path("assets/animal-continuum")
for name in ("livestock-sheep", "livestock-cattle", "livestock-swine", "livestock-horse", "sea-dolphin", "sea-shark"):
    alb = Image.open(asset_dir / f"{name}.jpg").convert("RGB")
    det_im = Image.open(asset_dir / f"{name}-detail.webp").convert("RGBA")
    assert alb.size == (1024, 1024), f"{name}.jpg size {alb.size}"
    assert det_im.size == (1024, 1024), f"{name}-detail.webp size {det_im.size}"
    d = np.asarray(det_im, dtype=np.uint8)
    assert int(d[..., 2].min()) >= 128, f"{name}-detail has negative normal Z: {d[...,2].min()}"
    assert int(d[..., 3].min()) >= 35 and int(d[..., 3].max()) <= 255, f"{name}-detail roughness out of bounds"
print(json.dumps({"ok": True, "normalZMin": summary["normalZMin"]}))
`, [tmpDir]);
    assert.equal(JSON.parse(out.trim()).ok, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // Verify WGSL TBDR limits (<= 16 sampled textures, <= 8 storage buffers) and removal of fake luminance bump.
  const { HERD_CONTINUUM_MATERIAL_SPEC } = await import('../js/wgsl/herds.js');
  const { DOLPHIN_CONTINUUM_MATERIAL_SPEC, MARINE_CONTINUUM_MATERIAL_SPEC } = await import('../js/wgsl/dolphins.js');
  const { continuumModuleWGSL } = await import('../js/wgsl/continuum-cut.js');
  const { WATER_CAPTURE_DIRECTIVE, waterCaptureWGSL } = await import('../js/water-optics.js');
  const { surfaceWaveSource } = await import('../js/wgsl/surface-coupling.js');

  const countMatches = (s, re) => [...s.matchAll(re)].length;
  const texRe = /\bvar\s+\w+\s*:\s*texture_(?:2d|2d_array|3d|cube|depth_2d|depth_2d_array)\b/g;
  const ssboRe = /\bvar<storage\b/g;

  const herdView = continuumModuleWGSL({ pass: 'view', material: HERD_CONTINUUM_MATERIAL_SPEC });
  assert.doesNotMatch(herdView, /dMapLumX|dMapLumY/, 'herds shader uses real tangent-space normal maps, not fake luminance bump');
  assert.match(herdView, /var\s+livestockDetail\s*:\s*texture_2d_array<f32>/);
  assert.ok(countMatches(herdView, texRe) <= 16, `herds textures <= 16 (${countMatches(herdView, texRe)})`);
  assert.ok(countMatches(herdView, ssboRe) <= 8, `herds storage <= 8 (${countMatches(herdView, ssboRe)})`);

  for (const [label, material] of [['dolphin', DOLPHIN_CONTINUUM_MATERIAL_SPEC], ['marine', MARINE_CONTINUUM_MATERIAL_SPEC]]) {
    const view = continuumModuleWGSL({ pass: 'view', material });
    const capture = continuumModuleWGSL({
      pass: 'capture',
      material,
      capture: {
        directive: WATER_CAPTURE_DIRECTIVE,
        tail: (o) => surfaceWaveSource(3, 2, 3, 'captureSeaSampler') + waterCaptureWGSL({ ...o, surfaceWaves: true, land: false }),
      },
    });
    assert.ok(countMatches(view, texRe) <= 16, `${label} view textures <= 16 (${countMatches(view, texRe)})`);
    assert.ok(countMatches(capture, texRe) <= 16, `${label} capture textures <= 16 (${countMatches(capture, texRe)})`);
    assert.ok(countMatches(view, ssboRe) <= 8, `${label} view storage <= 8 (${countMatches(view, ssboRe)})`);
    assert.ok(countMatches(capture, ssboRe) <= 8, `${label} capture storage <= 8 (${countMatches(capture, ssboRe)})`);
  }
});
