#!/usr/bin/env bash
# Builds the Earthwing buildings kernel: C++17 -> wasm32-freestanding.
# fp contraction stays off so float ops match the JS reference bit-for-bit.
set -euo pipefail
cd "$(dirname "$0")"
ZIG_CXX=${ZIG_CXX:-/tmp/toolchains/zig/zig}
mkdir -p ../../public/wasm
"$ZIG_CXX" c++ -target wasm32-freestanding -std=c++17 -O3 -msimd128 -fno-exceptions -fno-rtti -nostdlib \
  -ffp-contract=off \
  -Wl,--no-entry -Wl,--export-memory -Wl,--strip-all \
  buildings_mesh.cpp -o ../../public/wasm/buildings_mesh.wasm
ls -l ../../public/wasm/buildings_mesh.wasm
