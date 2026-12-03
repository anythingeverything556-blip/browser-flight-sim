#!/usr/bin/env bash
# Build the Rust BET kernel to public/wasm/bet_core.wasm (wasm32-unknown-unknown, release).
set -euo pipefail
cd "$(dirname "$0")"
export PATH="$HOME/.cargo/bin:$PATH"
cargo build --release --target wasm32-unknown-unknown
mkdir -p ../../public/wasm
cp target/wasm32-unknown-unknown/release/bet_core.wasm ../../public/wasm/bet_core.wasm
echo "built public/wasm/bet_core.wasm ($(wc -c < ../../public/wasm/bet_core.wasm) bytes)"
