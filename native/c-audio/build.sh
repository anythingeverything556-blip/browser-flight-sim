#!/usr/bin/env bash
# Builds the Earthwing audio DSP kernel: C11 -> wasm32-freestanding.
# Output: public/wasm/audio_dsp.wasm (loaded by src/audio-dsp-wasm.js and the
# AudioWorklet processor public/audio-worklet-dsp.js).
set -euo pipefail
cd "$(dirname "$0")"
ZIG_CC=${ZIG_CC:-/tmp/toolchains/zig/zig}
mkdir -p ../../public/wasm
"$ZIG_CC" cc -target wasm32-freestanding -std=c11 -O3 -msimd128 -ffp-contract=off -nostdlib \
  -Wl,--no-entry -Wl,--export-memory -Wl,--strip-all \
  audio_dsp.c -o ../../public/wasm/audio_dsp.wasm
ls -l ../../public/wasm/audio_dsp.wasm
