# Blackbird Owner / Earthwing — full private package (Polyglot WASM + Cauliflower Clouds + AudioWorklet DSP)

This is one complete ZIP, not an overlay or a set of parts. Extract once into an empty directory. All project source, native WebAssembly sources (`native/`), prebuilt `.wasm` binaries (`public/wasm/`), AudioWorklet DSP processor (`public/audio-worklet-dsp.js`), aircraft assets, audio, tools, tests, and notices are included under `blackbird-owner/`. `SHA256SUMS.txt` at the top level covers every project file; on Linux, run `sha256sum -c SHA256SUMS.txt` from the extraction directory.

From `blackbird-owner/`, use Node.js 24 or newer:

```sh
npm ci
npm ci --prefix tools/da40-tooling
npm test
npm run build
npm run dev -- --host 127.0.0.1
```

To rebuild all six WebAssembly kernels from source (requires Rust `wasm32-unknown-unknown`, Zig 0.14+, and AssemblyScript `asc`):

```sh
npm run build:wasm
```

Dependencies (`node_modules/`), generated `dist/`, `native/rust-bet/target/`, deployment state, Git history, and deployment credentials are not bundled. Prebuilt `.wasm` binaries are bundled under `public/wasm/` so `npm test`, `npm run build`, and `npm run dev` work out of the box without installing Rust/Zig/AssemblyScript.

## What's new (3 December 2026)

- **Cauliflower Volumetric Clouds (legacy billboard clouds removed):**
  - Deleted `src/clouds.js`; all graphics presets (Low, Normal, High, Ultra) now render real 3D volumetric cauliflower cumulus clouds with adaptive step/scale budgets.
  - Upgraded 3D cloud noise to a single-fetch RGBA 64³ Perlin-Worley + 3-octave Worley FBM volume (`cloud_noise.wasm`, 3.4 KB, 0/255 bit-exact JS parity), 1,400–2,400 m vertical cumulus towers, 3-octave Hillaire/Schneider multi-scattering with Beer-Powder crevice sculpting, dual-lobe Henyey-Greenstein silver lining, cool slate-blue shadowed undersides, smooth surface refinement, and synchronized ground cloud shadows.
  - Staggered far shadow cascades in `src/shadows.js` and added an optional WebGPU/WGSL compute & render cloud path (`src/webgpu-clouds.js`) with seamless automatic WebGL2 fallback.
- **Polyglot WebAssembly + AudioWorklet DSP (6 binaries / 7 runtime modules, ~132 KiB on disk):**
  - `bet_core.wasm` (**Rust**, 64.7 KB) — 120 Hz Blade Element Theory aerodynamics, BEMT props, plus crash plane-clipping mesh splitting & rigid-body debris physics (`src/crash-wasm.js`).
  - `terrain_dem.wasm` (**Zig SIMD**, 41.1 KB) — Terrarium DEM decode, spike repair, photo balance, plus `terrainBuildMesh` vertex/normal/skirt builder.
  - `trees_raster.wasm` (**C11 SIMD**, 12.9 KB) — polygon/line mask rasterizer & forest scatter.
  - `buildings_mesh.wasm` (**C++17 SIMD**, 8.7 KB) — vertex indexing, collision sweeps, wall extrusion, and ear-clipping roof triangulation (`bm_extrude`, `bm_roof_tri`).
  - `cloud_noise.wasm` (**AssemblyScript SIMD**, 3.4 KB) — RGBA 64³ Perlin-Worley + 32³ Worley FBM cauliflower cloud noise.
  - `audio_dsp.wasm` (**C11 SIMD**, 2.7 KB) + `public/audio-worklet-dsp.js` — glitch-free AudioWorklet procedural DSP for piston/turboprop/turbofan harmonics, afterburner, prop blade-pass, wind/slipstream, and gear/ground roll with bit-exact JS fallback.
  - `src/wasm-runtime.ts` (**strict TypeScript**) — typed coordinator reporting all 7 active modules (`window.__sim.wasm.status()`).
- **Aircraft & Cockpit Realism + Stutter Elimination:**
  - Wired all **261/261** F27 cockpit instrument clips in `src/f27instruments.js` (with dt-damped needles and opt-in telemetry channels) and **52** SR-71 analog gauge clips (`SR71_ANALOG_CLIPS`) in `src/sr71cockpit.js`.
  - Eliminated per-frame Three.js math allocations in F27/SR-71/C172/DA40 hot loops, added per-cell dirty canvas tracking to `src/c172gauges.js`, capped heavy (>1.5 MiB) city tile promotions to 2/frame in `src/buildings.js`, and switched terrain imagery uploads in `src/terrain.js` to nearest-first ordering.
- **Strict TypeScript Hardening & Responsive HUD:**
  - Added strict `tsconfig.json` (`tsc --noEmit`: 0 errors) and migrated `src/aircrafts.ts`, `src/flight-lifecycle.ts`, `src/nav.ts`, and `src/wasm-runtime.ts` using Node 24 erasable syntax with backward-compatible `.js` shims.
  - Added `viewport-fit=cover`, safe-area insets, ≥44px coarse-pointer touch targets, and dark contrast HUD pills for bright-cloud readability (`index.html`, `src/flight-hud.css`, `src/flight-shell.css`), with zero inline CSP violations.
- **Verification:** **213/213** scripts in `npm test` passed, strict `tsc --noEmit` passed (0 errors), all 6 WASM kernels rebuilt cleanly via `npm run build:wasm`, Vite production build succeeded, and headless Chrome under exact production `_headers` CSP verified DA40, SR-71, C172, F27, and 390×844 mobile with 7/7 WASM engines active and 0 console/page/shader/CSP errors.

The original `LICENSE` and `NOTICE.md` are unchanged. This archive is for private owner use and includes third-party material subject to its original notices.
