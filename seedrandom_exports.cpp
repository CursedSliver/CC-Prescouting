// seedrandom_exports.cpp
// ---------------------------------------------------------------
// Emscripten bindings for the namespace-based SeedRandom API.
//
// The PRNG core (seedrandom.h / seedrandom.cpp) is now organized under
// the `CCCPP` namespace as the `prng` class plus the free function
// `generate_canonical`. This file exposes a single global instance of
// CCCPP::prng to JavaScript, preserving the legacy class-based API:
//
//   Module.seedrandom(seed: string) -> void
//   Module.random()                  -> number
//
// One global instance is sufficient: the Emscripten runtime is
// single-threaded, and the JS API expects a single underlying generator.
// ---------------------------------------------------------------

#include <cstdint>
#include <string>
#include <emscripten/bind.h>

#include "seedrandom.cpp"

namespace {

// Single global generator. Replaced (not mutated) on reseed: the legacy
// `prng` class has no public reseed method, and a fresh instance gives
// a fully reset RC4 state, which is exactly what a reseed requires.
CCCPP::prng* g_rng = nullptr;

} // namespace

void seedrandom(const std::string& seed) {
    delete g_rng;
    g_rng = new CCCPP::prng(seed);
}

double random_impl() {
    return g_rng->operator()();
}

EMSCRIPTEN_BINDINGS(seedrandom_module) {
    emscripten::function("seedrandom", &seedrandom);
    emscripten::function("random", &random_impl);
}
