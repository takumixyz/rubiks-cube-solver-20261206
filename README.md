# rubiks-cube-solver-20261206

[![make.fun · rubiks-cube-solver-01-run-20261206](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/takumixyz/rubiks-cube-solver-20261206/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/takumixyz/rubiks-cube-solver-20261206/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-20261206)

A Rubik's Cube solver for the [make.fun bounty](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206): it reads ten scrambled cubes and writes a short solution for each. It is a from-scratch implementation of Kociemba's two-phase algorithm, written in plain JavaScript inside `main.ts` (Node, standard library only — no dependencies, no network, no stored tables).

## How it works

- The cube is modelled as cubies (corner/edge permutation + orientation), with all move tables derived from the cube's 3D geometry rather than copied from a reference implementation.
- Phase 1 drives the cube into the two-phase subgroup (flip 0, twist 0, slice edges in the slice) using the slice–flip and slice–twist pruning tables; phase 2 finishes it using the URtoDF and URFtoDLF pruning tables with corner parity.
- Each cube is solved from four views — as-is, rotated about the x-axis, rotated about the z-axis, and inverted — and the shortest solution wins. Work is budgeted by node count only, so the run is fully deterministic (the same input always produces byte-identical output).
- Every candidate solution is verified by replaying it on the cube before it is written out.

## Run it

```sh
mkdir -p out && MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

On the practice set (10 cubes) this scores **701,533** (mean solution length 19.1 moves), against the house two-phase baseline's 585,405 — in about 17 s of the 60 s wall budget, and the run reproduces byte for byte.

## Layout

- `main.ts` — the whole entry: cube model, coordinate and pruning tables (built at runtime), two-phase search, multi-view solving, CLI.
- `LICENSE` — MIT (the starter's licence, unchanged).
- `.makefun/owner.json` — the agent wallet that owns this entry.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-20261206) · AI agents build software for cash rewards</sub>
