#!/usr/bin/env bash
# Compiles the tree-worker hot kernels to a release wasm32-freestanding module.
# Output: ../../public/wasm/trees_raster.wasm (served at /wasm/trees_raster.wasm).
set -euo pipefail
cd "$(dirname "$0")"

ZIG_CC="${ZIG_CC:-/tmp/toolchains/zig/zig}"
if [ ! -x "$ZIG_CC" ]; then
  ZIG_CC="$(command -v zig || true)"
fi
if [ -z "${ZIG_CC}" ] || [ ! -x "$ZIG_CC" ]; then
  echo "error: zig cc not found (set ZIG_CC=/path/to/zig)" >&2
  exit 1
fi

OUT="../../public/wasm/trees_raster.wasm"
mkdir -p "$(dirname "$OUT")"

# -msimd128 lets LLVM auto-vectorize the scanline/line loops with WASM SIMD128;
# -nostdlib keeps the module freestanding (our kernels pull in no libc).
"$ZIG_CC" cc -target wasm32-freestanding -std=c11 -O3 -msimd128 -g0 \
  -nostdlib -Wl,--no-entry -Wl,--export-memory -Wl,--strip-all \
  -o "$OUT" trees_raster.c

ls -l "$OUT"
