#!/usr/bin/env python3
"""Pack cooked PBR maps (Nano Banana 3 / MaterialCraft) for all cultivated botanicals into Waterworld's
4 compact 2D tile-grid texture atlases under `assets/vineyard-continuum/` (every axis <= 2048 px
so iOS Safari / WebKit CoreGraphics & WebGPU stay cleanly inside 2048/4096 limits):

  - bark-albedo.webp (2048 x 1536, 4x3 grid of 512x512 layers 0..9: 6 barks + 4 fruits, sRGB)
  - bark-detail.webp (2048 x 1536, 4x3 grid of 512x512 layers 0..9: RGB = tangent normal, A = roughness)
  - leaf-albedo.png  (512 x 512,   2x2 grid of 256x256 layers 0..3: grapevine, apple, olive, fig cutouts)
  - leaf-detail.png  (512 x 512,   2x2 grid of 256x256 layers 0..3: RGB = venation normal, A = roughness)

Uses native 512x512 `forestmodeler/assets/materials/textures/chestnut/bark_*.png` directly when
present at >= 512px (Nano Banana 3 revamp), falling back to cooking via MaterialCraft from
`chestnut_bark_raw.jpg` only if the pre-baked textures are smaller than 512px.
"""
from __future__ import annotations

import json
from pathlib import Path
import sys
import tempfile

import numpy as np
from PIL import Image

WATERWORLD = Path(__file__).resolve().parents[1]
FORESTMODELER = Path("/Users/alexwall/dev/forestmodeler")
OUT_DIR = WATERWORLD / "assets" / "vineyard-continuum"
TEX_DIR = FORESTMODELER / "assets" / "materials" / "textures"
PROV_JSON = FORESTMODELER / "assets" / "materials" / "genome_texture_provenance.json"

BARK_SIZE = 512
BARK_COLS = 4
BARK_ROWS = 3
LEAF_SIZE = 256
LEAF_COLS = 2
LEAF_ROWS = 2


def _pack_tile_grid(layers: list[np.ndarray], cols: int, rows: int, fill: tuple[int, int, int, int]) -> np.ndarray:
    size = layers[0].shape[0]
    grid = np.empty((rows * size, cols * size, 4), dtype=np.uint8)
    grid[..., :] = np.array(fill, dtype=np.uint8)
    for idx, tile in enumerate(layers):
        r, c = divmod(idx, cols)
        grid[r * size:(r + 1) * size, c * size:(c + 1) * size, :] = tile
    return grid


def _load_rgba(path: Path, size: int) -> np.ndarray:
    im = Image.open(path).convert("RGBA")
    if im.size != (size, size):
        im = im.resize((size, size), Image.Resampling.LANCZOS)
    return np.asarray(im, dtype=np.uint8)


def _pack_detail(normal_path: Path, rough_path: Path, size: int) -> np.ndarray:
    n_arr = _load_rgba(normal_path, size)
    r_arr = _load_rgba(rough_path, size)
    out = np.empty((size, size, 4), dtype=np.uint8)
    out[..., :3] = n_arr[..., :3]
    out[..., 3] = r_arr[..., 0]
    return out


def _cook_chestnut_stake_512(tmp_dir: Path) -> tuple[Path, Path, Path]:
    """Resolve 512x512 split-chestnut stake bark: prefer pre-baked >=512px Forestmodeler textures, else cook via MaterialCraft."""
    ch = TEX_DIR / "chestnut"
    ch_alb, ch_nrm, ch_rgh = ch / "bark_albedo.png", ch / "bark_normal.png", ch / "bark_roughness.png"
    if ch_alb.is_file() and ch_nrm.is_file() and ch_rgh.is_file():
        with Image.open(ch_alb) as im:
            if im.width >= BARK_SIZE and im.height >= BARK_SIZE:
                return ch_alb, ch_nrm, ch_rgh

    sys.path.insert(0, str(FORESTMODELER))
    sys.path.insert(0, str(FORESTMODELER / "scripts"))
    import bake_materialcraft_plant_materials as bmc

    raw_path = FORESTMODELER / "assets" / "materials" / "ai_source" / "chestnut_bark_raw.jpg"
    if not raw_path.is_file() or not bmc.MATERIALCRAFT_BIN.is_file():
        return ch_alb, ch_nrm, ch_rgh

    mc = bmc.CraftRpcClient(bmc.MATERIALCRAFT_BIN, 7917, "MATERIALCRAFT", "waterworld_stake_2026")
    try:
        bmc._bake_seamless_surface_mc(
            graph_name="chestnut_stake_tmp",
            raw_path=raw_path,
            out_dir=tmp_dir,
            prefix="stake",
            mc=mc,
            seed=4211,
            size=BARK_SIZE,
            norm_strength=2.2,
            normal_xy_scale=0.52,
            normal_z_floor=0.84,
            r_min=0.72,
            r_max=0.95,
            ao_floor=0.62,
            cav_opacity=0.06,
            spec_high=0.30,
        )
    finally:
        mc.close()
    # Remove temp .sbs/.mcmat that _bake_seamless_surface_mc writes in forestmodeler's sbs/mcmat dirs
    for p in (bmc.SBS_DIR / "chestnut_stake_tmp.sbs", bmc.MCMAT_DIR / "chestnut_stake_tmp.mcmat"):
        if p.is_file():
            p.unlink()
    return tmp_dir / "stake_albedo.png", tmp_dir / "stake_normal.png", tmp_dir / "stake_roughness.png"


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    prov = json.loads(PROV_JSON.read_text())

    with tempfile.TemporaryDirectory() as tmp_str:
        stake_alb, stake_nrm, stake_rgh = _cook_chestnut_stake_512(Path(tmp_str))

        # Order MUST match VINEYARD_BARK_LAYER / VINEYARD_MAT in js/vineyard-continuum.js:
        # 0: BARK (grapevine), 1: STAKE (chestnut), 2: CANE (grapevine cane),
        # 3: BARK_APPLE, 4: BARK_OLIVE, 5: BARK_FIG,
        # 6: GRAPE, 7: APPLE, 8: OLIVE, 9: FIG
        bark_fruit_specs = [
            ("grapevine_bark", TEX_DIR / "grapevine" / "bark_albedo.png", TEX_DIR / "grapevine" / "bark_normal.png", TEX_DIR / "grapevine" / "bark_roughness.png"),
            ("chestnut_stake", stake_alb, stake_nrm, stake_rgh),
            ("grapevine_cane", TEX_DIR / "grapevine" / "cane_albedo.png", TEX_DIR / "grapevine" / "cane_normal.png", TEX_DIR / "grapevine" / "cane_roughness.png"),
            ("apple_bark", TEX_DIR / "apple" / "bark_albedo.png", TEX_DIR / "apple" / "bark_normal.png", TEX_DIR / "apple" / "bark_roughness.png"),
            ("olive_bark", TEX_DIR / "olive" / "bark_albedo.png", TEX_DIR / "olive" / "bark_normal.png", TEX_DIR / "olive" / "bark_roughness.png"),
            ("fig_bark", TEX_DIR / "fig" / "bark_albedo.png", TEX_DIR / "fig" / "bark_normal.png", TEX_DIR / "fig" / "bark_roughness.png"),
            ("grape_fruit", TEX_DIR / "grapevine" / "fruit_albedo.png", TEX_DIR / "grapevine" / "fruit_normal.png", TEX_DIR / "grapevine" / "fruit_roughness.png"),
            ("apple_fruit", TEX_DIR / "apple" / "fruit_albedo.png", TEX_DIR / "apple" / "fruit_normal.png", TEX_DIR / "apple" / "fruit_roughness.png"),
            ("olive_fruit", TEX_DIR / "olive" / "fruit_albedo.png", TEX_DIR / "olive" / "fruit_normal.png", TEX_DIR / "olive" / "fruit_roughness.png"),
            ("fig_fruit", TEX_DIR / "fig" / "fruit_albedo.png", TEX_DIR / "fig" / "fruit_normal.png", TEX_DIR / "fig" / "fruit_roughness.png"),
        ]

        # 0: LEAF_VINE, 1: LEAF_APPLE, 2: LEAF_OLIVE, 3: LEAF_FIG
        leaf_specs = [
            ("grapevine", TEX_DIR / "grapevine" / "foliage_albedo.png", TEX_DIR / "grapevine" / "foliage_normal.png", TEX_DIR / "grapevine" / "foliage_roughness.png"),
            ("apple", TEX_DIR / "apple" / "foliage_albedo.png", TEX_DIR / "apple" / "foliage_normal.png", TEX_DIR / "apple" / "foliage_roughness.png"),
            ("olive", TEX_DIR / "olive" / "foliage_albedo.png", TEX_DIR / "olive" / "foliage_normal.png", TEX_DIR / "olive" / "foliage_roughness.png"),
            ("fig", TEX_DIR / "fig" / "foliage_albedo.png", TEX_DIR / "fig" / "foliage_normal.png", TEX_DIR / "fig" / "foliage_roughness.png"),
        ]

        bark_alb_layers = [_load_rgba(alb, BARK_SIZE) for _, alb, _, _ in bark_fruit_specs]
        bark_det_layers = [_pack_detail(nrm, rgh, BARK_SIZE) for _, _, nrm, rgh in bark_fruit_specs]
        leaf_alb_layers = [_load_rgba(alb, LEAF_SIZE) for _, alb, _, _ in leaf_specs]
        leaf_det_layers = [_pack_detail(nrm, rgh, LEAF_SIZE) for _, _, nrm, rgh in leaf_specs]

        bark_alb_grid = _pack_tile_grid(bark_alb_layers, BARK_COLS, BARK_ROWS, (96, 82, 68, 255))
        bark_det_grid = _pack_tile_grid(bark_det_layers, BARK_COLS, BARK_ROWS, (128, 128, 255, 224))
        leaf_alb_grid = _pack_tile_grid(leaf_alb_layers, LEAF_COLS, LEAF_ROWS, (0, 0, 0, 0))
        leaf_det_grid = _pack_tile_grid(leaf_det_layers, LEAF_COLS, LEAF_ROWS, (128, 128, 255, 160))

        out_files = [
            ("bark-albedo.webp", bark_alb_grid, "WEBP", {"quality": 92, "method": 6}),
            ("bark-detail.webp", bark_det_grid, "WEBP", {"quality": 94, "method": 6}),
            ("leaf-albedo.png", leaf_alb_grid, "PNG", {"optimize": True}),
            ("leaf-detail.png", leaf_det_grid, "PNG", {"optimize": True}),
        ]
        for stale in ("bark-albedo.png", "bark-detail.png"):
            sp_stale = OUT_DIR / stale
            if sp_stale.is_file():
                sp_stale.unlink()
        for fname, arr, fmt, save_kw in out_files:
            p = OUT_DIR / fname
            Image.fromarray(arr, mode="RGBA").save(p, fmt, **save_kw)
            print(f"wrote {str(p.relative_to(WATERWORLD)):42s} {arr.shape[1]}x{arr.shape[0]}  {p.stat().st_size / 1024:7.1f} KB")

        # Report per-species leaf coverage & aspect ratio for baker verification
        for (sp, _, _, _), alb_arr in zip(leaf_specs, leaf_alb_layers):
            cover = float((alb_arr[..., 3].astype(np.float32) / 255.0).mean())
            aspect = float(prov.get(sp, {}).get("cutoutAspectRatio", 1.5))
            print(f"  leaf {sp:10s}: cutoutAspectRatio={aspect:.4f}, meanAlphaCover={cover:.4f}")


if __name__ == "__main__":
    main()
