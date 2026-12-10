# Earthwing GitHub Updates-Only Overlay (2026-12-10)

Public-safe diff against `anythingeverything556-blip/browser-flight-sim@09930b3` (`main`): **20 modified, 3 added** source/config/test files (plus updated overlay metadata).

## Changes Included
- **Boot & loader resilience (`src/boot.js`, `src/aircraft-visual.js`):** Added `vite:preloadError` recovery, dynamic import retries with exponential backoff, and a single-reload guard via `sessionStorage`.
- **Building destruction & collision (`src/building-destruction.js`, `src/buildcollide.js`, `src/buildings.js`, `src/buildings-worker.js`, `src/audio.js`, `src/crash.js`, `src/main.js`):** Procedural building collapse/debris simulation, live collider box updates, impact telemetry, low-speed wing-damage/bounce vs high-speed crash handling, water-aware wreck options, cockpit canopy-crack overlay, and synthesized collapse sound.
- **Reflections, shading & post-processing (`src/reflection-probe.js`, `src/sky.js`, `src/terrain.js`, `src/post.js`, `src/warmup.js`, `src/vclouds.js`, `src/glasswater.js`):** Terrain reflection probe folded into the environment map (`invTone`/ACES preserved), screen-space exhaust heat-haze distortion, FidelityFX RCAS sharpening (included in shader warmup), procedural building roof/wall shading, cloud edge/scattering tuning, and windshield droplet refinements.
- **F/A-18C visuals & displays (`src/f18c-visual.js`, `src/f18c-displays.js`, `src/f18c-reheat.js`):** Canopy rain effects, darker cockpit materials, stronger mirror reflections, sharper Mach shock diamonds, reordered DDIs with synthetic-vision attitude display and cobalt HSI map.
- **Imagery, config & tests (`src/imagery-sources.js`, `vite.config.js`, `test/overhaul-pillars-test.mjs`, `test/scripts.json`):** Additional regional imagery color curves, `allowedHosts: true` for Vite dev/preview servers, and regression coverage for the overhaul pillars.

## Omitted Areas
- Private/third-party binary models and source archives (`public/models/sr71/*`, `public/models/f18c/*`, `public/models/manifest-f18c-*.json`, `public/models/da40/source/*`)
- Owner-only build proof artifacts (`asset-build/*`)
- No deletions of existing GitHub-only files
