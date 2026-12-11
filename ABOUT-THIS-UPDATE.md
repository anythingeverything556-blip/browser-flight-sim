# Earthwing GitHub Updates-Only Overlay (2026-12-10, fifth update)

Diff against `anythingeverything556-blip/browser-flight-sim@09930b3` (`main`): **31 modified, 10 added** source/config/test files, plus this note, `CHANGESET.txt` and `SHA256SUMS.txt`. Upload with repository paths (*Add file → Upload files*). Asset binaries (`public/models/…`) and owner proof files (`asset-build/…`) are not included.

## New in this update
- **Real reflections on water and wet ground (`src/post.js`, `src/terrain-shader.js`, `src/main.js`):** on Vibrant and Max, lakes and sea reflect the shore, mountains, buildings and aircraft instead of only the sky; wet runways and puddles in rain do the same. Reuses the previous frame (half-res colour + distance), no second scene render. Clouds and Eco unchanged. Test: `test/water-reflections-test.mjs`.

## Earlier today (fourth update)
- **Green forests instead of black ones (`src/trees.js`):** forest canopy taken from satellite photos sits near 3 % reflectance and the filmic tone curve drew it as black blobs. Canopies darker than ~9 % are lifted toward it (at most 2.5×, hue kept); lighter trees are unchanged. Test: `test/tree-canopy-test.mjs`.

## Earlier today (third update)
- **Regional roofs (`src/building-regions.js`, `src/buildings-worker.js`):** where pitched roofs are the norm, buildings up to 4–8 storeys with no roof data get gabled/hipped roofs (rectangles) or a roof sloping up from every wall to an inset top (irregular footprints). Walls stop at the eaves instead of growing fake top floors. Building triangles in central Zurich: 880k → 883k. Test: `test/building-regions-test.mjs`.
- **Max scenery distance (`src/main.js`):** buildings and trees draw to 1.25× the base distance on Max instead of 1.5×. Over Zurich at 900 m: 274 → 247 draw calls. `test/shadows-lod-fps-test.mjs` updated to match.

## Earlier on 2026-12-10
- **SR-71 markings flicker fixed (`src/sr71visual.js`):** the source decal meshes (tail number, stars, USAF, stencils, oil streaks, cockpit placards; 49 materials flagged `decal` in the glTF extras) lay exactly on the skin and z-fought it whenever the camera moved, in every preset. They are now lifted in depth (log and reversed depth), one small step per source draw order. Test: `test/sr71-decal-bias-test.mjs`.
- **Max view distance (`src/main.js`, `index.html`):** Max now streams detailed terrain within 75 km (grows with altitude) instead of unlimited; Vibrant stays at 42 km. Nothing else in Max changes. `test/render-quality-regression-test.mjs` updated to match.
- **Faster imagery (`src/imagery-sources.js`):** request depth now follows each host's protocol. HTTP/2 CloudFront tile caches get more in flight (swisstopo 10 → 24, Japan GSI 10 → 20, ACT ArcGIS 8 → 16; measured 240 swisstopo tiles in 2.3 s vs 5.4 s). HTTP/1.1 hosts that allowed more than Chrome's 6 connections (PDOK, DC, Geneva, Tasmania, Québec, Bologna) are capped at 6 so extra requests no longer wait unseen behind lower-priority tiles. Test: `test/imagery-slots-test.mjs`; the Swiss trace snapshot in `test/terrain-select-test.mjs` is updated because tiles now arrive sooner.
- **More varied buildings at no frame cost (`src/building-regions.js`, `src/buildings-worker.js`, `src/buildings.js`):** buildings without source colours take regional wall and roof palettes (Mediterranean, Alpine, Nordic, NW Europe, North America, desert, East Asia, tropics, Latin America, southern temperate) chosen in the worker, with per-building colour drift; windows get a per-building glazing tint (clear, green, bronze, blue). Same draw calls and triangles; no new texture lookups. Test: `test/building-regions-test.mjs`.

## Included from the first update
See `CHANGESET.txt` for the full file list: SR-71 cockpit lighting/load, rendering and reflection-probe performance, wing-detachment floating-parts fix, and the earlier overhaul changes since `09930b3`.

## Verification
`npm test`: all 225 scripts pass. Production build passes.
