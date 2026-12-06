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

Round 2 (resubmit-all audit) keeps the algorithm and spends the same deterministic budget better: improvement sweeps seed the search with the incumbent solution instead of re-deriving an upper bound from scratch, view states and their proven-depth memo persist across sweeps so no depth is re-proven at the same bound, and the shared node budget rises to 22M. On the kit's practice set the solver scores 730,085 (lengths 16,17,18,20,18,19,19,19,19,17) against the standing entry's 707,854, and 820,870 on a fresh set of ten 17-move scrambles, all solutions verified.

## Running it

```sh
node main.ts
```

Reads `/input/<id>/cube.txt` for each instance and writes `/output/<id>/solution.txt` (`MAKEFUN_INPUT_DIR` / `MAKEFUN_OUTPUT_DIR` override the paths).
