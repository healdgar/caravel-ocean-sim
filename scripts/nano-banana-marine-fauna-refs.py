#!/usr/bin/env python3
# Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
"""Generate 12 canonical neutral-pose studio reference photos via Nano Banana 3 (`gemini-nano-banana-3`)
for Tripo HD v3.1 3D reconstruction of Waterworld's shallow-water marine fauna continuum.

Every image follows strict photogrammetry/3D-reconstruction framing:
  - Single isolated whole biological specimen centered with generous margin (100% uncropped)
  - Solid uniform neutral light-grey studio backdrop (#dcdcdc), zero ground plane, zero water, zero pedestal
  - Soft shadowless diffused studio lighting (de-lit albedo clarity for Tripo PBR reconstruction)
  - Neutral symmetric rest pose suited for GPU SWIM animation (straight fish spine, splayed crab/lobster legs,
    upright fluted giant clam V-cup, compact mussel bed clump)

Usage:
  python3 scripts/nano-banana-marine-fauna-refs.py [--only=blue_tang,giant_clam] [--workers=4]
"""
from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
import sys

from PIL import Image, ImageDraw

WATERWORLD = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(Path(__file__).resolve().parent))

from nano_banana_pbr import DEFAULT_MODEL, NanoBananaRequest, run_nano_banana

REFS_DIR = WATERWORLD / ".tripo" / "marine-fauna" / "refs"
CACHE_DIR = WATERWORLD / ".cache" / "marine-fauna-refs"

STUDIO_SUFFIX = (
    " Isolated single complete specimen centered in frame with generous empty margin on all four sides, "
    "no cropping of any fin, antenna, leg, or shell tip. Pure flat uniform neutral light-grey studio background (#dcdcdc), "
    "NO water, NO ocean, NO ripples, NO bubbles, NO sand, NO rocks, NO seabed, NO pedestal, NO shadows on background, "
    "NO text or labels. Soft even shadowless diffused museum photogrammetry studio lighting, hyper-detailed biological "
    "anatomy and natural surface micro-texture, photorealistic 3D asset reference."
)

# 3/4 canonical studio angles give Tripo HD v3.1 exact lateral silhouette + 3D width + clean front/rear depth cues!
SPECIES_REFS: list[tuple[str, str]] = [
    (
        "blue_tang",
        "Photorealistic biological 3D studio reference of a single Atlantic Blue Tang (Acanthurus coeruleus) reef fish "
        "in a slight front-right three-quarter lateral profile facing right, perfectly straight neutral unbent swimming spine "
        "(zero tail curve). Deep laterally-compressed oval disc body in vibrant royal cobalt-sapphire blue with subtle fine "
        "longitudinal striations, distinct gill operculum, realistic round golden-ringed dark glossy eye, small terminal mouth, "
        "continuous cobalt dorsal and anal fins fully extended, sleek swept-back pectoral fins, crisp bright yellow scalpel "
        "spine at the tail base, and a sharply forked bright golden-yellow caudal tail fin." + STUDIO_SUFFIX,
    ),
    (
        "parrotfish",
        "Photorealistic biological 3D studio reference of a single terminal-phase Caribbean Stoplight Parrotfish (Sparisoma viride) "
        "in a slight front-right three-quarter lateral profile facing right, perfectly straight neutral unbent body spine. "
        "Stout fusiform reef fish body covered in large distinct hexagonal turquoise-emerald and teal scales, pale fused parrot-like "
        "beak mouth, salmon-rose lower belly and anal fin, vivid bright yellow stoplight spot at the upper gill corner and yellow "
        "crescent band at the tail base, realistic golden-orange eye, extended dorsal and forked caudal fins." + STUDIO_SUFFIX,
    ),
    (
        "sergeant_major",
        "Photorealistic biological 3D studio reference of a single Caribbean Sergeant Major damselfish (Abudefduf saxatilis) "
        "in a slight front-right three-quarter lateral profile facing right, perfectly straight neutral unbent spine. "
        "Crisp oval laterally-compressed reef damselfish body with bright lemon-yellow upper back transitioning to pearlescent "
        "silvery-white flanks and belly, five bold crisp vertical charcoal-black bars across the flanks, glossy dark eye, "
        "translucent extended spiny dorsal fin, anal fin, sleek pectoral fins, and deeply forked silvery caudal tail fin." + STUDIO_SUFFIX,
    ),
    (
        "sea_bream",
        "Photorealistic biological 3D studio reference of a single Mediterranean and Iberian White Sea Bream (Diplodus sargus) "
        "in a slight front-right three-quarter lateral profile facing right, perfectly straight neutral unbent spine. "
        "High-arched oval coastal fish body covered in gleaming silvery-steel cycloid scales with darker olive-slate dorsal countershading, "
        "six subtle vertical charcoal flank bars, an unmistakable bold black saddle band on the caudal peduncle just ahead of the tail, "
        "clear gill plate, realistic silvery-gold eye, fully extended dorsal/anal fins, and a sharply forked dark-edged tail fin." + STUDIO_SUFFIX,
    ),
    (
        "atlantic_pollock",
        "Photorealistic biological 3D studio reference of a single cold-water North Atlantic Pollock (Pollachius virens) "
        "in a slight front-right three-quarter lateral profile facing right, perfectly straight neutral unbent streamlined spine. "
        "Elongated muscular fusiform gadoid fish with dark olive-bronze-green dorsal back, a crisp pale curved lateral line running "
        "head to tail, gleaming silvery-grey flanks and pale belly, protruding lower jaw, realistic dark eye, three distinct triangular "
        "dorsal fins and two anal fins along the back and belly, sleek pectoral fins, and a broad forked dark olive tail fin." + STUDIO_SUFFIX,
    ),
    (
        "spiny_lobster",
        "Photorealistic biological 3D studio reference of a single Caribbean Spiny Lobster (Panulirus argus) in an elevated "
        "front-right three-quarter view facing front-right, neutral symmetric standing posture on an invisible flat plane. "
        "Sculpted cylindrical spiny carapace with horn-like supraorbital spines over stalked black eyes, mottled warm mahogany-brown, "
        "ochre, and amber-tan chitin with bright cream-yellow ocelli spots on the six articulated overlapping abdominal tail segments, "
        "broad five-blade fanned tail, eight jointed striped amber walking legs cleanly splayed outward with zero overlap, and two "
        "thick tapering swept-back spiny whip antennae (NO heavy crusher claws)." + STUDIO_SUFFIX,
    ),
    (
        "atlantic_lobster",
        "Photorealistic biological 3D studio reference of a single live raw North Atlantic / Maine Clawed Lobster (Homarus americanus) "
        "in an elevated front-right three-quarter view facing front-right, neutral symmetric standing posture on an invisible flat plane. "
        "Rich living dark blue-green, slate-navy, and deep olive-brown mottled speckled chitin shell (NOT boiled red!), heavy asymmetric "
        "crusher and ripper front claws with subtle burnt-orange tips held cleanly forward, six overlapping segmented curved tail somites "
        "with broad fanned tail, eight jointed dark walking legs cleanly separated and planted outward, stalked dark eyes, and swept antennae." + STUDIO_SUFFIX,
    ),
    (
        "shore_crab",
        "Photorealistic biological 3D studio reference of a single North Atlantic Rock Shore Crab (Carcinus maenas / Cancer irroratus) "
        "in an elevated front-right three-quarter view facing front-right, neutral symmetric standing posture on an invisible flat plane. "
        "Broad domed hexagonal-oval carapace with serrated anterolateral teeth in mottled dark olive-green, bronze-brown, and sandy-ochre "
        "granular chitin, two compact folded defensive pincer claws held cleanly forward, stalked dark eyes along the front rim, and "
        "eight clearly separated jointed walking legs splayed symmetrically outward." + STUDIO_SUFFIX,
    ),
    (
        "blue_crab",
        "Photorealistic biological 3D studio reference of a single Atlantic Blue Crab (Callinectes sapidus) in an elevated "
        "front-right three-quarter view facing front-right, neutral symmetric standing posture on an invisible flat plane. "
        "Wide diamond-shaped olive-slate-green and greyish-brown carapace terminating in two sharp needle-like lateral spines, "
        "vivid cobalt-blue and sapphire legs with bold white joints and bright red-orange claw tips on the two forward-held pincers, "
        "six jointed walking legs and two broad flat cobalt-blue rear swimming paddles cleanly separated and splayed symmetrically." + STUDIO_SUFFIX,
    ),
    (
        "queen_conch",
        "Photorealistic biological 3D studio reference of a single Caribbean Queen Conch shell (Aliger gigas) in an elevated "
        "three-quarter view resting naturally on an invisible flat plane with the broad glossy flared aperture wing lip clearly visible. "
        "Sculpted cream-ochre and warm tan calcareous logarithmic spiral shell with prominent crowned shoulder spines ringing the whorls, "
        "rough weathered organic periostracum ridges on the outer spire, and a luminous smooth glossy rose-pink and salmon-apricot "
        "porcelain inner aperture lip flaring cleanly outward." + STUDIO_SUFFIX,
    ),
    (
        "giant_clam",
        "Photorealistic biological 3D studio reference of a single tropical reef Fluted Giant Clam (Tridacna maxima) in an elevated "
        "front-three-quarter view resting upright on its ventral hinge on an invisible flat plane. "
        "Heavy twin deeply-fluted chalky cream-white and warm ivory calcareous shell valves with 5 bold interlocking radial ribs and "
        "raised concentric fluted scute scales, parted cleanly open at a natural 35-degree V-angle, cradling lush ruffled wavy fleshy "
        "iridescent electric cobalt-blue, turquoise, and emerald-streaked mantle tissue draped organically over both scalloped zig-zag "
        "inner shell margins with visible central dark-rimmed inhalant and exhalant siphon openings." + STUDIO_SUFFIX,
    ),
    (
        "blue_mussel",
        "Photorealistic biological 3D studio reference of a single compact rounded natural intertidal cluster of 10 tightly interlocking "
        "North Atlantic Blue Mussels (Mytilus edulis) anchored together into a single cohesive mound clump on an invisible flat base, "
        "elevated three-quarter view. Glossy deep indigo-black and dark slate-blue teardrop wedge bivalve shells with fine concentric "
        "growth rings, subtle pale blue-grey worn chalky umbo tips, tightly clustered at organic radiating angles, with two small dark "
        "rounded periwinkle snail shells nestled cleanly at the base of the clump (all shells physically touching the single mound)." + STUDIO_SUFFIX,
    ),
]


def make_contact_sheet(paths: list[tuple[str, Path]], out_path: Path) -> None:
    cols, rows = 4, 3
    cell = 512
    sheet = Image.new("RGB", (cols * cell, rows * cell), (220, 220, 220))
    draw = ImageDraw.Draw(sheet)
    for idx, (key, p) in enumerate(paths):
        if not p.exists():
            continue
        im = Image.open(p).convert("RGB").resize((cell, cell), Image.Resampling.LANCZOS)
        r, c = divmod(idx, cols)
        sheet.paste(im, (c * cell, r * cell))
        draw.rectangle([c * cell + 6, r * cell + 6, c * cell + 210, r * cell + 34], fill=(20, 24, 30))
        draw.text((c * cell + 14, r * cell + 13), f"{idx:02d} {key}", fill=(245, 248, 252))
    out_path.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(out_path, format="PNG")


def generate_one(key: str, prompt: str, force: bool) -> tuple[str, Path]:
    out = REFS_DIR / f"{key}.png"
    if out.exists() and not force:
        print(f"  [cache] {key} -> {out}", flush=True)
        return key, out
    req = NanoBananaRequest(
        prompt=prompt,
        model=DEFAULT_MODEL,
        aspect_ratio="1:1",
        image_size="2K",
        thinking_level="high",
    )
    out.parent.mkdir(parents=True, exist_ok=True)
    if force and out.exists():
        out.unlink()
    run_nano_banana(req, out, cache_dir=CACHE_DIR)
    print(f"  [nb3]   {key} -> {out} ({out.stat().st_size // 1024} KB)", flush=True)
    return key, out


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--only", default="", help="Comma-separated subset of species keys")
    ap.add_argument("--workers", type=int, default=4)
    ap.add_argument("--force", action="store_true")
    ap.add_argument("--sheet", type=Path, default=None)
    args = ap.parse_args()

    wanted = {s.strip() for s in args.only.split(",") if s.strip()} if args.only else None
    jobs = [(k, p) for k, p in SPECIES_REFS if wanted is None or k in wanted]
    REFS_DIR.mkdir(parents=True, exist_ok=True)

    print(f"Generating {len(jobs)} Nano Banana 3 studio references (workers={args.workers})...", flush=True)
    results: dict[str, Path] = {}
    with ThreadPoolExecutor(max_workers=max(1, args.workers)) as pool:
        futs = {pool.submit(generate_one, k, p, args.force): k for k, p in jobs}
        for fut in as_completed(futs):
            k, p = fut.result()
            results[k] = p

    all_paths = [(k, REFS_DIR / f"{k}.png") for k, _ in SPECIES_REFS]
    sheet_path = args.sheet or (REFS_DIR / "contact_sheet.png")
    make_contact_sheet(all_paths, sheet_path)
    print(f"Wrote contact sheet: {sheet_path}", flush=True)


if __name__ == "__main__":
    main()
