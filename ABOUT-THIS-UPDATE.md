# GitHub mirror update kit — Polyglot WASM + Zero-Grain Volumetric Clouds + AudioWorklet DSP

Comparison base: `anythingeverything556-blip/browser-flight-sim` @ `c5ce6547b254a8aa9852dd875dd8abcb87a42894`
Live deployed bundle: `index-7bqeASpB.js` / `main-ih_021gk.js` (`earthwing.pages.dev` and `sr71-blackbird.pages.dev`)

This ZIP contains all **141 public-safe files** that are new or modified compared to the GitHub repository at their exact repository-relative paths, plus `MIRROR-DIFF.json` and `SHA256SUMS.txt`.

## Deleted paths to remove from the GitHub repo (1)
- `src/clouds.js`

## Key changes included
- **Zero-grain, zero-line volumetric cauliflower clouds (`src/vclouds.js`, `src/cloudshadow.js`, `src/cloudlayer.js`, `src/cloud-noise.js`, `native/as-clouds/cloud_noise.ts`, `public/wasm/cloud_noise.wasm`, `src/webgpu-clouds.js`):** Removed legacy billboard `src/clouds.js`; rebuilt with corrected Schneider Perlin-Worley cauliflower sculpting, 2-channel convective weather/height field, continuously stratified quadratic raymarching with isotropic temporal hash + ping-pong TAA variance clipping, 4-octave normalized multi-scattering, and optional WebGPU/WGSL compute/render path.
- **6 native WebAssembly kernels / 7 runtime modules (`native/*`, `public/wasm/*.wasm`, `public/audio-worklet-dsp.js`, `src/*-wasm.js`, `tools/build-wasm.sh`):** Rust BET + crash physics (`bet_core.wasm`), Zig SIMD terrain DEM + mesh builder (`terrain_dem.wasm`), C++17 SIMD building mesh/extrusion/roof triangulation (`buildings_mesh.wasm`), C11 SIMD tree rasterizer (`trees_raster.wasm`), AssemblyScript SIMD cauliflower cloud noise (`cloud_noise.wasm`), and C11 SIMD AudioWorklet DSP (`audio_dsp.wasm`).
- **Cockpit realism & stutter fixes (`src/f27instruments.js`, `src/sr71cockpit.js`, `src/c172gauges.js`, `src/buildings.js`, `src/terrain.js`):** All 261 F27 clips wired, 52 SR-71 analog clips calibrated, zero per-frame Three.js math allocations, dirty-cell C172 canvas repaints, capped heavy city tile uploads, nearest-first terrain imagery.
- **Strict TypeScript contracts & responsive HUD (`tsconfig.json`, `src/aircrafts.ts`, `src/flight-lifecycle.ts`, `src/nav.ts`, `src/wasm-runtime.ts`, `src/flight-hud.css`, `src/flight-shell.css`, `index.html`).**
- **Verification:** `213/213` scripts in `npm test`, `tsc --noEmit` 0 errors, `npm run build:wasm` 6/6 binaries, live Chrome production-CSP verified on both Pages sites with 0 errors.

Omitted (298 paths, listed in `MIRROR-DIFF.json`): owner-only/private review artifacts and third-party aircraft media/source bundles (`public/models/sr71/*`, `public/models/da40/source/*`, `asset-build/*`, `handoff/*`, `notes/*`, `repair-evidence/*`, `REPAIR-HANDOFF.md`, `src/vendor/fzstd-LICENSE`).
Upstream-only files preserved (2 paths, listed under `upstream_only_not_deleted` in `MIRROR-DIFF.json`): public/models/SR71_lod.glb, public/models/SR71_sim.glb.

No credentials or deployment state are included. Keep deploying live sites from the owner copy.

## Discord community invite links (4 December 2026)
- Added direct `https://discord.gg/sD8wgnGc3t` invite links (`target="_blank" rel="noopener noreferrer"`) on the launch hero (`#hero-discord`), inside the Flight setup footer (`#flight-discord`, visible on desktop and mobile), in the floating in-game sidebar rail (`#rail-discord`), in the Controls & help sheet (`#sheet-help`), and in `README.md`.
- No Discord widget API requests; production CSP in `public/_headers` is unchanged.
- Added `test/discord-links-test.mjs` (registered in `test/scripts.json`).
- **Verification & deploy:** `214/214` scripts in `npm test`, `npm run build`, deployed to both `earthwing.pages.dev` (`https://17ff5805.earthwing.pages.dev`) and `sr71-blackbird.pages.dev` (`https://a89bfd44.sr71-blackbird.pages.dev`), and verified live on both URLs.
