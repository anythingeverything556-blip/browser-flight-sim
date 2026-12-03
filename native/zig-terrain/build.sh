#!/bin/sh
# Builds the terrain DEM / photo-balance kernels to WebAssembly.
# Output: public/wasm/terrain_dem.wasm (loaded by src/terrain-wasm.js).
set -e
cd "$(dirname "$0")"
ZIG="${ZIG:-/tmp/toolchains/zig/zig}"
mkdir -p ../../public/wasm
"$ZIG" build-exe terrain_dem.zig \
  -target wasm32-freestanding \
  -OReleaseFast \
  -fno-entry \
  -rdynamic \
  -mcpu=generic+simd128 \
  -fstrip -femit-bin=../../public/wasm/terrain_dem.wasm
# zig also drops the link object next to the binary; it must not ship.
rm -f ../../public/wasm/terrain_dem.wasm.o
