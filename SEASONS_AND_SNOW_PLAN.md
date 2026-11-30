# Seasons and snow cover: plan

Status: 2026-11-30. Steps 1 (the snow state) and 2 (the snow core on every family) are built; steps 3–5 are plans.

## Where the seasons stand

One calendar drives everything: `gameDateMs()` (js/main.js) is the voyage's date, the astronomy follows it, and a living
board lives one model day per game day (js/board-life.js `boardDayAt`). The scenery reads it in only one place:
`terrain.setCalendar` → `meadowGrass.setCalendar` (js/meadow-grass.js).

| Family | Follows the season? | Where |
|---|---|---|
| Sun, moon, day length | yes, by real date and latitude | js/astronomy.js |
| Sky and weather | yes: the board's day in port, the ocean's climate at sea; snow falls only where winters are cold enough | js/weather-state.js `boardSky`, js/main.js `followWorldSky` |
| Rain on surfaces | yes: film, pools, ripples on every family | js/wgsl/rain-surface.js |
| Crops | yes: wheat, barley, rye, fallow, vines, olives, garden, maize, each through its year | js/meadow-crops.js `meadowCropMixes` |
| Leaf litter under trees | yes: it falls with each kind's own leaf fall where it grows, and rots down | js/meadow-crops.js `meadowLitterMixes`, js/forest-phenology.js `forestLitterCalendar` |
| Wild sward | **in snow only**: where snow lies it is cured to straw (`snowCured`); otherwise each species has a fixed `dry` share, so Lisbon's hills never brown in August | js/meadow-grass.js `packMeadowSward`, js/wgsl/snow-surface.js |
| Deciduous trees | yes: buds break and leaves come out over weeks, turn their kind's autumn colours, brown and fall, and the crown stands bare through the winter, each kind's calendar moved by its climate | js/forest-phenology.js, js/wgsl/continuum-wind.js `continuumLeafSeason`, js/continuum-cards.js `bareTypes` |
| Woodland library | **no**: only the `leafy` bank ships; the source's `dormant` bank is dropped for memory | scripts/prepare-woodland.py, js/woodland.js |
| Ground's base colour | **no** | js/wgsl/terrain.js |
| Snow lying | yes: a pack at four heights that the sky lays and the warmth melts, on every family through the rain core; molding it close up is still to do | js/weather-state.js, js/main.js `followSnow`, js/wgsl/snow-surface.js |
| Ice on harbours and rivers | **no** | — |
| River stage, floods | **no** visual, though the board keeps `W.flooding` | BACKLOG.md "Hydrology" |
| Livestock and townsfolk dress | **no** seasonal coats or clothing | — |

So scenery has a full year in the fields, under the trees and in their crowns. The biggest gaps left are the wild
sward's dry summer, the ground's colour and ice.

## Snow cover

### 1. How much snow, and where (sparse sim state, CPU)

`createWeatherState` already steps `film` and `pool` from what falls. Snow joins it as scalars for the region,
stepped once a frame, with no per-pixel work on the CPU:

- **Air temperature at sea level:** the monthly mean from `estimateLocalClimateProfile`, interpolated by day, plus
  a daily swing (smaller under cloud) and a weather offset (snow days near or below 0 °C). Nothing in the game has an
  air temperature yet; this adds one, and gunnery's sound speed can read it too.
- **Snow-water equivalent (SWE):** grows with `falling` while the type is snow (sleet partly, by
  `PRECIPITATION_WATER`). It melts by degree-days (about 3–5 mm of water per °C per day, more in sun), and faster
  under rain falling on snow.
- **Density and age:** fresh snow is about 100 kg/m³ and settles to 250–350 over days. Depth is SWE ÷ density, so
  1 mm of water makes about 1 cm of fresh snow. Albedo falls with age, from about 0.88 when fresh to 0.6 old and
  0.35 dirty.
- **Settle on load:** like `weather.settle`, a career begun in January starts with the cover that climate and date
  give, not bare ground.
- **The board:** Castle & Commons keeps one realm-wide `W.snowpack` (0–100). It gains 3 a day on winter snow and
  storm days and melts in other seasons, and it costs farms their yield. It is climate-blind: Lisbon's board builds
  a snowpack on its "snow" days, which `boardSky` already turns to rain. One truth means a staged passage
  (scripts/board-upstream.mjs) that accrues the board's snowpack from the port's temperature, by the same rule as
  ours. Its yields then match what is drawn, and the game reads its depth back in port through the board status.

The pack is kept at four heights (0, 400, 1,000 and 2,000 m), each with its own air by the lapse rate and more snow
the higher it lies, so mountains whiten first. The frame gains `snowDepth: vec4f` (the depth at those heights, m)
and `snow: vec4f` (how fresh, how wet, the air at sea level °C, snow falling in mm of water an hour). That takes the
frame from 544 to 576 bytes. `F.weather.w` stays free.

Built (step 1):
- js/weather-state.js: `climateDayTempC`, `climateAirTempC`, `precipitationAt`, `createSnowpack`, `stepSnowpack`
  and `settleSnowpack`.
- js/coastal-world.js: profiles now carry `monthlyTempC` and `monthlyPrecipMm`; the climate cache moves to v3 so
  real normals keep them.
- js/main.js `followSnow`:
  - settles the pack when new land comes or the date leaps more than 20 days;
  - otherwise steps it by the game date's own step;
  - picks the career sky's rain, sleet or snow by the air (`boardSky` now takes the air, not the coldest month).
- Board staged passage `climate-weather-day`, given the port's months through the runtime's `setClimate` hook
  (js/board-life.js `climate`).

The career keeps the pack (js/weather-state.js `serializeSnowpack`, `restoreSnowpack`), so a reload goes on from the
snow that lay, not the climate's mean.

### 2. How it looks (one WGSL core, every family)

Add `js/wgsl/snow-surface.js` beside the rain core, as the same kind of shared include (AGENTS.md §3.7): each
material hands it the albedo, roughness, normal, pixel footprint, sky view and how much snow it can hold, and gets
back the snow's albedo, normal, roughness and cover. The spatial rule runs per pixel and is closed-form, so the far
continuum needs no texture:

- **Snowline:** air temperature at the pixel's height (−6.5 °C per km), so mountains whiten first and stay white
  longest.
- **Slope and pitch:** sheds above about 40–50° (roofs by pitch; thatch holds more than tile). Cliffs stay dark.
- **Wind:** scoured from windward crests, drifted into lee hollows and against walls, using `F.windP` as the rain
  core does.
- **Sky view:** thin under dense crowns and none under eaves, the rain core's `sky` term.
- **Aspect:** in a thaw, faces towards the sun bare first.
- **Use of the ground:** streets and roads are trodden to grey slush by the board's traffic, field furrows show
  through a thin cover, and shores stay bare inside the salt line.
- **Optics:** highly forward-scattering, with blue in shadow from the sky's light, sub-pixel glints that fade with
  footprint (as rain rings do), and wet snow turning to the rain core's film.
- **Families:** ground, buildings and roofs, boulders, props, ships' decks and yards, and herds' backs. Tree
  clusters and far cards whiten their upward-facing leaf and bough texels: cards already carry view-tangent normals
  and material flags, so one rule holds across the whole continuum.
- **Meadow:** the blade cull pass (compute) drops blades shorter than the local depth and lets tall stalks stand
  out of it. Hidden blades are never discarded in the fragment pass, so TBDR rules hold.

Built (step 2):
- js/wgsl/snow-surface.js `snowOn`, inside the rain core, so every family's `rainWetSurface` call snows by one rule:
  height between the pack's bands, pitch (none past about 50°), sky, wind (drifted into the lee), drift and tufts, ways
  trodden (`holds` above 1) packed grey, none on the wet shore and none under the still sea (`snowAboveSea`, thinning
  through the swash), so a seabed seen through shallow water stays sand. Rain on snow soaks it, and no water stands on
  it.
- `rainWetStanding` for thin things: what stands lower than the snow lying is buried; above it, a thing holds its share
  (`catches`) of what is fresh, or of any snow in a hard frost. Blades and the far sward stand by their own height;
  needles 0.55, boughs 0.35, coats 0.15, carts 0.6; far tree cards as their near clusters, other cards as surfaces.
- Meadow: the sow pass cuts blades the snow buries (`snowGroundDepth`, the same depth the ground draws); a blade's
  lower part is drawn under the snow; the far field mixes in lit snow by its sward's height. Where snow lies the sward
  standing out of it is cured to straw (`snowCured`), by one rule for the sown blades, the field and the far meadow.
- Not a link: the pack follows the game's date (the voyage's), not `astroDate`, which moves only the sky.
- City paving's `holds` is 1.5, as the land's paved ways.
- tests/snow-surface-gpu.test.mjs.
- Not yet: aspect (sun-facing faces bare first in a thaw), snow's forward scatter and blue shadow, sub-pixel glints,
  field furrows through a thin cover, and trunks and legs buried at their feet.

### 3. Moldable snow close up (GPU fields)

Snow gets physical depth only near the eye, where it can be shaped. The land's crater tiles show the pattern: 8 m
tiles of 64 cells, 12.5 cm a cell, which the land's cut already refines to (js/land-craters.js,
js/land-continuum.js `landContinuumDig`).

- **Rings round the camera,** wrap-addressed (toroidal) so they scroll without copying:
  - a fine ring of 512² at 4 cm, about 20 m across: boot treads and hooves;
  - a near ring of 512² at 12.5 cm, 64 m across: troughs, ruts and drifts, true geometry at the crater cell;
  - a coarse ring of 512² at 50 cm, 256 m across: trails that outlast the near ring.

  Each texel holds the snow's own height above ground and its compaction. That is about 1 MB a ring.
- **Geometry:** the land's vertex shader stands its surface at ground + snow, and the cut adds the snow's relief to
  each patch's error as slack, as skinned meshes add pose slack. Where the fine ring holds tracks, patches subdivide
  to its cell, as they do over pits. Relief finer than a ball (tread patterns) is a detail layer (AGENTS.md §3.6).
- **What molds it is all on the GPU:** a contact pass per family reads its own pose buffer and writes footprints
  with `atomicMin` into a storage buffer. A resolve pass then turns that into the ring textures. There is no readback
  and no CPU footstep list.
  - crew: the UE5 skeleton's foot joints;
  - townsfolk and livestock: feet and hooves;
  - wagons: wheel contacts from closed-form route placement;
  - beached hulls: the keel line;
  - shot: crater records blast the snow out and throw dark spoil over it.
- **Fresh snow refills tracks,** because new snow raises every texel and a trough is stored as a deficit against
  the level. Melt lowers everything and leaves trodden paths as the last snow, as packed snow does.
- **Persistence:** the rings are not saved; a reload shows the cover fresh-fallen over old trails, and the region's
  SWE and age are saved with the career.
- **Hands later:** spades, snowballs and drifts dug from doors use the same stamp path, as one more contact source.

### 4. Physical couplings (AGENTS.md rule 1)

- **Footing:** walkers stand on ground plus the compacted remainder (about depth × ρ/400). In powder their shins go
  under the surface, which the ring draws round them.
- **Gunnery:** deep snow smothers a ball's graze, while frozen ground under a thin cover throws it on further. It
  belongs in `js/gunnery-control.js` ground contact, by depth, density and air temperature.
- **Ships:** snow on decks is a shading layer that rides the part's transform. Its weight is too small to matter to
  stability.

### 5. Order of work

1. **Snow state:** temperature, SWE, density, settle on load, the frame field, the climate-gated board snowpack
   passage, and tests in tests/weather.test.mjs. No GPU needed.
2. **Snow core on every family:** the closed-form rule, meadow burial and snow on far cards. This step makes winter
   visible everywhere.
3. **Rings, contacts and land relief:** the moldable close-up.
4. **Couplings:** footing and ricochet.
5. **Ice:** freeze-up of harbours and rivers by degree-days (the Baltic, Québec), ships beset, and hoarfrost on clear
   nights below 0 °C.

## The rest of the seasons

Deciduous trees are built, without a rebake (js/forest-phenology.js):

- Each kind keeps forestmodeler's four dates (budburst, full leaf, leaf fall, bare), placed for southern New England,
  moved 4 days a degree by the climate's warmth against Harvard Forest's: spring earlier, autumn later, the south half
  a year round. Only a subtropical winter (coldest month past 15 °C) keeps a share of leaves; past 23 °C none fall.
- The stand pass writes each tree's spring and autumn clocks and its autumn colour (two of its kind's, mixed per tree)
  into its record; each leaf's lot among its tree's leaves (from its wind word) says when it comes out and falls, so a
  crown fills and thins leaf by leaf over weeks. A leaf out of season is left out by its pose (`hidden`); no discard.
- Young leaves come out pale; turned ones take their colour against their own brightness, then brown before they fall.
- The far body's crown thins to its twigs as a whole; the cards bake every deciduous kind a second time bare and pick
  the bare tile per texel-locked clump, so a crown thins alike near and far.
- Still to do: buds that grow out from the leaf's foot need the foot in the pack (a rebake); today a leaf appears whole,
  pale and young.

The wild sward greens and browns by the climate's wet and dry months (Lisbon's dry summer), and the ground's base
colour follows the sward. These need nothing from the GPU queue but a bake slot for the trees.

## Questions for the owner

1. "Moldable": is it enough that the world molds the snow (feet, hooves, wheels, hulls, shot), or should the player's
   own hands shape it too (digging, snowballs)?
2. Should the board's snowpack be made climate-true by a staged passage, so its farms suffer only where snow can
   lie? Recommended.
