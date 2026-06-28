#!/usr/bin/env bash
# build.sh — compile the namespace-based SeedRandom (seedrandom.h /
# seedrandom.cpp) plus its Emscripten binding shim (seedrandom_exports.cpp)
# into an ES module.
#
# Produces seedrandom.js + seedrandom.wasm in the project root.
#
# Notes on the namespace transition (class -> namespace CCCPP):
#   * The PRNG core now lives in `namespace CCCPP { class prng { ... } }`
#     plus the free function `generate_canonical`. seedrandom_exports.cpp
#     holds a single `CCCPP::prng*` and binds two free functions
#     (`seedrandom`, `random`) to it.
#   * `seedrandom_exports.cpp` does `#include "seedrandom.cpp"` to pull
#     the implementation into the binding TU (the namespace is header-
#     guarded so a second translation unit including seedrandom.h alone
#     would only see the declarations). We also list seedrandom.cpp
#     explicitly so header changes trigger a rebuild of the binding shim.
#   * Embind (`--bind`) and the Emscripten flags are unaffected by the
#     class -> namespace move: embind binds whatever free functions we
#     hand it, not class members.
#
# Notes on the module format:
#   * We emit a real ECMAScript module (EXPORT_ES6=1) and pair it with
#     MODULARIZE=1, so the file ends with `export default Module`. That
#     lets the browser load it via `import` from `app.js` (which is
#     already `<script type="module">` in index.html) without any
#     classic-script shim tag. It also lets Node load it as ESM
#     (`package.json` already has `"type": "module"`), so `node --test`
#     can pull in the same artifact.
#   * ENVIRONMENT=web,node keeps both browser `fetch` and Node's
#     `fs.readFile` paths available to the Emscripten loader, so the
#     companion `seedrandom.wasm` resolves correctly in both runtimes.

set -euo pipefail

PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$PROJECT_DIR"

# --- Locate / install Emscripten -----------------------------------------
EMSDK_DIR="${EMSDK_DIR:-$HOME/emsdk}"
EMSDK_ENV="$EMSDK_DIR/emsdk_env.sh"

if ! command -v emcc >/dev/null 2>&1; then
    if [ ! -f "$EMSDK_ENV" ]; then
        echo ">> Emscripten not found. Cloning emsdk into $EMSDK_DIR ..."
        git clone https://github.com/emscripten-core/emsdk.git "$EMSDK_DIR"
    fi
    echo ">> Installing + activating latest Emscripten ..."
    "$EMSDK_DIR/emsdk" install latest
    "$EMSDK_DIR/emsdk" activate latest
fi

# shellcheck disable=SC1090
source "$EMSDK_ENV" >/dev/null 2>&1 || true

# --- Compile -------------------------------------------------------------
echo ">> Compiling namespace-based SeedRandom to WebAssembly (ESM) ..."
emcc \
    seedrandom_exports.cpp \
    -include seedrandom.h \
    -O2 \
    -std=c++17 \
    -s WASM=1 \
    -s MODULARIZE=1 \
    -s EXPORT_ES6=1 \
    -s EXPORT_NAME="Module" \
    -s SINGLE_FILE=0 \
    -s ENVIRONMENT=web,node \
    --bind \
    -o seedrandom.js

echo ">> Build complete: seedrandom.js + seedrandom.wasm"
