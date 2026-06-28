# CC-Prescouting

A minimal workspace that compiles an RC4-style PRNG (`seedrandom.cpp`) to
WebAssembly and exposes it side-by-side with David Bau's reference JS
implementation. `all_randoms.js` instantiates both and installs them on
`window` for any consumer to use.

## Files

| File | Purpose |
| --- | --- |
| `seedrandom.h` / `seedrandom.cpp` | RC4-style PRNG core (`CCCPP` namespace). |
| `seedrandom_exports.cpp` | Emscripten Embind bindings (`seedrandom` / `random`). |
| `seedrandom_reference.js` | David Bau's reference seedrandom, kept for reading. |
| `build.sh` | One-shot build script (installs emsdk if missing). |
| `all_randoms.js` | Instantiates both RNGs and exposes them on `window`. |
| `app.js` | Stub entry point. |
| `index.html` | Page that loads the build + RNG setup. |
| `styles.css` | Page styling. |
| `seedrandom.js` / `seedrandom.wasm` | **Generated** by `build.sh` (ES module). |

## Build

```bash
bash build.sh
```

The first run downloads + activates the Emscripten SDK (~few hundred MB)
and then produces `seedrandom.js` and `seedrandom.wasm` in the project
root.

## Run

Serve the directory with any static server, e.g.:

```bash
python3 -m http.server 8000
```

Then open <http://localhost:8000/index.html>.

## Exposed RNGs

After `all_randoms.js` runs, two generators are available:

```js
window.OriginalRNG  // David Bau's reference seedrandom, off-Math
window.ModuleRef    // Emscripten-compiled seedrandom
```

Both expose the same two-function surface:

```js
rng.seedrandom(seed);   // string — reseed the generator
rng.random();           // number in [0, 1) — advance state & return
```

`ModuleRef` also has `.ready` (boolean) and `.loadError` (Error | null)
so callers can wait for WASM load completion (e.g. via the
`randoms:ready` window event fired by `all_randoms.js`).
