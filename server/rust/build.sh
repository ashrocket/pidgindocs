#!/usr/bin/env bash
# Builds the Rust core and writes the WebAssembly module to server/src/core/wasm/.
# The output is committed, so people who only install or import PidginCore need no Rust tools.
set -euo pipefail
cd "$(dirname "$0")"

bindgen_version=0.2.130
if ! wasm-bindgen --version 2>/dev/null | grep -qx "wasm-bindgen ${bindgen_version}"; then
  echo "Install wasm-bindgen ${bindgen_version}: cargo install wasm-bindgen-cli --version ${bindgen_version} --locked" >&2
  exit 1
fi

# Keep local paths out of the module, so every machine builds the same bytes.
export RUSTFLAGS="--remap-path-prefix=${CARGO_HOME:-$HOME/.cargo}=/cargo --remap-path-prefix=$PWD=/pidgincore"
cargo build --release --locked --target wasm32-unknown-unknown
rm -rf ../src/core/wasm/snippets
wasm-bindgen --target web --remove-name-section --remove-producers-section \
  --out-dir ../src/core/wasm target/wasm32-unknown-unknown/release/pidgincore.wasm
