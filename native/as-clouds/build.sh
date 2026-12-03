#!/usr/bin/env bash
# Builds the Earthwing cloud-noise kernel: AssemblyScript -> wasm32.
# Pure f64 scalar math and wasm has no fp contraction, so results match the
# JS reference (src/cloud-noise.js) bit-for-bit.
set -euo pipefail
cd "$(dirname "$0")"
ASC=${ASC:-/tmp/toolchains/as/node_modules/.bin/asc}
mkdir -p ../../public/wasm
"$ASC" cloud_noise.ts -O3 --runtime stub --noAssert --enable simd \
  -o ../../public/wasm/cloud_noise.wasm
ls -l ../../public/wasm/cloud_noise.wasm
