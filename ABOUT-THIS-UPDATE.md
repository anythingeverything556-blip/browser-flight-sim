# Earthwing GitHub Update — Performance Modes, Dynamic Render Bubble & Machine Optimizations (2026-12-05)

Contains all **30 public-safe files** (27 modified, 3 added) that differ from `anythingeverything556-blip/browser-flight-sim` @ `5d466e5cc6ffbb04073ece5186ae8ff9f4d4e024`, plus `MIRROR-DIFF.json` and `SHA256SUMS.txt`.

## What changed

- **Dynamic render bubble around the aircraft (`src/terrain.js`, `src/vclouds.js`, `src/trees.js`, `src/buildings.js`):** Eco (22 km terrain / 38 km clouds) and Vibrant (42 km terrain / 55 km clouds) dynamically bound terrain subdivision, mesh culling, far-behind LRU eviction, scenery shadows, and cloud raymarch range around the aircraft as you fly; Max renders full horizon range.
- **Three performance modes (`index.html`, `src/main.js`, `src/gpuclass.js`):** Replaces Low/Normal/High/Ultra with **Eco**, **Vibrant**, and **Max** (migrating legacy saves automatically) and wires automatic first-run hardware selection (`detectMachineProfile` / `firstRunGfx`) plus refresh-aware dynamic resolution (`dynres.js`) for Eco and Vibrant.
- **macOS & Windows integrated-GPU optimizations (`src/boot.js`, `src/post.js`, `src/vclouds.js`, `src/renderer-size.js`, `src/terrain-worker.js`, `src/terrain-shader.js`, `src/sf50visual.js`, `src/silshadow.js`):**
  - Reversed depth enabled across all modes including Eco (preserves Early-Z/Hi-Z on Intel/AMD iGPUs and Apple TBDR).
  - Half-resolution bloom, 1×1 dead `outRT` removal, RGBA8 `compRT` bandwidth mode on Eco/Win-iGPU, fixed `emptyTiles` cloud wiring, opaque canvas (`alpha: false`), and ProMotion >85 Hz → 60 Hz Eco pacing.
  - Uniform-bounded cloud loops (zero mode-switch FXC/MSL recompile stalls), `lastOd` opaque-interior light-march reuse, gated medium-carve 3D fetch, 3D shape mipmaps, moon-glint gate, SF50 display scaling/cadence, SilShadow mipmap removal, Safari `deviceMemory`/bitmap guards, and sub-native 4K iGPU pixel cap.
- **Previous fixes included vs GitHub:** 363 verified sub-5 cm OpenAerialMap surveys (`src/oam-imagery.js`), atomic terrain texture upgrades with anti-thrash hysteresis, and WebGL2-verified aircraft cloud-occlusion fix.
- **Verification:** 214/214 `npm test` scripts, `test/perf-modes-bubble-test.mjs`, `test/vclouds-aircraft-occlusion-test.mjs`, and production build (`index-DqVPuSdw.js` / `main-IgdtauJE.js`) deployed live to `earthwing.pages.dev` and `sr71-blackbird.pages.dev`.
