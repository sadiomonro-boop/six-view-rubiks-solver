# Six-View Two-Phase Rubik's Cube Solver

A deterministic two-phase (Kociemba) solver for 3x3x3 cubes, written from
scratch in TypeScript (Node 22, no dependencies, no network).

## How it works

- **Cubie model** — corner/edge permutation + orientation, with move tables
  for all 18 half-turn-metric moves.
- **Coordinates** — twist (3^7), flip (2^11), slice (C(12,4)), corner perm
  (8!), UD-edge perm (8!), middle perm (4!).
- **Pruning tables** — built at startup by breadth-first search: single
  coordinates plus the combined pairs twist+flip, slice+twist, slice+flip,
  corner+middle and edge+middle.
- **Search** — IDA* two-phase: phase 1 reaches the subgroup
  `<U,D,R2,L2,F2,B2>`, phase 2 solves inside it, with iterative deepening
  on total depth (16–23, plus a deeper fallback for unsolved cubes).
- **Six views** — the cube is solved from 3 axes (U/D, R/L, F/B) × {cube,
  inverse cube}; the shortest verified solution wins. Every candidate is
  verified by replaying it on the original cube before it is accepted.
- **Deterministic** — every search is cut off by a fixed node budget, never
  by the wall clock, so two runs write byte-identical outputs.

## Run

```sh
MAKEFUN_INPUT_DIR=<input> MAKEFUN_OUTPUT_DIR=<output> node main.ts
```

Reads `<input>/<id>/cube.txt` (54-letter Kociemba facelet string) and writes
`<output>/<id>/solution.txt` (space-separated moves, half-turn metric).

## Results (local)

- Practice set: **645,000** (10/10 solved; solutions 16–22 moves, mean 20.0).
- Fresh random set (kit generator): **625,260** (10/10 solved).
- Runtime: ~4 s for a 10-cube set on this VM (limit is 60 s).
- House baseline (two-phase 1.0.0): 564,967.

## License

MIT — see `LICENSE`.
