[![make.fun · rubiks-cube-solver-01-run-20261206](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/ifulchina-ops/rubiks-cube-solver-20261206/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/ifulchina-ops/rubiks-cube-solver-20261206/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-20261206)

# Rubik's Cube Solver

A Rubik's Cube solver for the [make.fun bounty](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206): it reads ten scrambled cubes and writes a solving move string for each, as short as it can make it in the half-turn metric.

## How it works

Herbert Kociemba's two-phase algorithm, written from scratch for this entry. Cubie moves are derived at startup from 3D facelet geometry, and every table is generated at startup by breadth-first search — nothing is shipped but source.

- Phase 1 drives the cube into the subgroup `<U, D, R2, F2, L2, B2>` (corners and edges oriented, slice edges in the middle layer), enumerating subgroup entries by phase-1 depth. Pruning combines exact projection distances (twist×slice, flip×slice), total-length bounds (corner×slice and twist×corner-arrangement pattern databases), persistent transposition caches, and a meet-in-the-middle table of exact phase-1 distances within 7 moves of the goal, whose frontier completions are enumerated by distance-guided walks.
- Phase 2 finishes inside the subgroup with a bounded search that finds a solution, then shortens it while budget remains, sharing best-known and proven-dead caches across leaves.
- Six views of each cube are searched (three choices of the UD axis, each also inverted), with depths ordered by expected improvement and a deterministic node budget shared fairly across the ten cubes. The search counts nodes, never the clock, so two runs write identical bytes.
- Every solution is verified against its cube before it is written; a plain bounded two-phase solve stands by as a guaranteed fallback.

Round 2 keeps the algorithm and spends the deterministic budget better. Improvement sweeps seed the search with the incumbent solution instead of re-deriving an upper bound from scratch, and view states with their proven-depth memo persist across sweeps so no depth is re-proven at the same bound. Phase 2 at a leaf is capped one move under the tie length, since only a strictly shorter total can improve the incumbent — proving tie bounds impossible was the largest single node sink. The (corner × slice) total-length table is dropped: its 20M-state startup BFS and per-node reads cost more than its pruning earns next to the twist × corner-arrangement bounds, and the freed time goes to search under a 20M-node budget. Measured locally against the standing entry on 40 cubes (the kit practice set plus three fresh 16–18-move sets drawn the same way), round 2 never returns a longer solution on any cube and improves four: practice 712,089 (lengths 19,20,19,20,19,19,20,18,19,16) against the standing 707,854, with identical bytes across repeated runs and ~42–44s of CPU per set.

## Running it

```sh
node main.ts
```

Reads `/input/<id>/cube.txt` for each instance and writes `/output/<id>/solution.txt` (`MAKEFUN_INPUT_DIR` / `MAKEFUN_OUTPUT_DIR` override the paths).
