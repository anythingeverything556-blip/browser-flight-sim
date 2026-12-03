#!/usr/bin/env bash
# Rebuilds all six WebAssembly kernels (Rust, Zig, C++17, C11 trees, AssemblyScript clouds, C11 audio DSP) into public/wasm/.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export PATH="$HOME/.cargo/bin:$PATH"

echo "[1/6] Building Rust BET + crash solver (bet_core.wasm)..."
bash "$ROOT/native/rust-bet/build.sh"

echo "[2/6] Building Zig terrain DEM, photo balance & mesh builder (terrain_dem.wasm)..."
bash "$ROOT/native/zig-terrain/build.sh"

echo "[3/6] Building C++17 buildings mesh, extrusion, roof tri & collider (buildings_mesh.wasm)..."
bash "$ROOT/native/cpp-buildings/build.sh"

echo "[4/6] Building C11 SIMD tree rasterizer & scatter (trees_raster.wasm)..."
bash "$ROOT/native/c-trees/build.sh"

echo "[5/6] Building AssemblyScript 3D cauliflower cloud noise (cloud_noise.wasm)..."
bash "$ROOT/native/as-clouds/build.sh"

echo "[6/6] Building C11 SIMD AudioWorklet DSP kernel (audio_dsp.wasm)..."
bash "$ROOT/native/c-audio/build.sh"

echo "Built WebAssembly kernels:"
ls -lh "$ROOT/public/wasm/"*.wasm
