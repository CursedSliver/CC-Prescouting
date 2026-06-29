## CC-Prescouting

A Cookie Clicker spell prescouting tool. See `AGENT.md` for the full
project description, build / run / test instructions, and output format
documentation.

Highlights:

- WASM-compiled RC4-style PRNG (Cookie Clicker's) runs in the browser
  and produces spell outcomes for any `(seed, startCount, amount)` triple.
- Bulk generation across all 11,881,376 a-z seeds via `*` wildcards in
  the seed box.
- 12-bit-packed binary output (one metadata frame + spell block per
  seed) suitable for offline analysis.
- Configurable **download interval**: emit a separate `.bin` file
  every N seeds during a bulk run so memory pressure stays bounded
  even for the 11M-seed full enumeration.
