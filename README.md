# Nonogram solver

Entry for make.fun's "Build the best nonogram solver, 2 December 2026" bounty
(https://make.fun/bounty/nonogram-solver-01-run-20261202). One program, no dependencies,
plain JavaScript in `main.ts` (Node 22 runs it directly).

## How it runs

The harness runs `node /bot/main.ts` once over the whole set. The program reads
`<input>/<id>/puzzle.txt` for every instance id in the input directory and writes
`<output>/<id>/solution.txt` for each. Input/output roots come from the
`MAKEFUN_INPUT_DIR` / `MAKEFUN_OUTPUT_DIR` environment variables, defaulting to
`/input` and `/output`.

Local run on the kit's practice set:

```
mkdir -p out && MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

## Formats

- `puzzle.txt`: `<width> <height>`, then one line of block lengths per row (top to
  bottom), then one per column (left to right), lengths separated by one space, an
  empty clue written as `0`.
- `solution.txt`: one line per row, each exactly `width` cells, `#` filled and `.`
  empty, a newline after each line.

## Algorithm

1. **Exact line solving by DP.** For every row and column, two DP tables (placements
   of the first *i* blocks within the first *j* cells, and the mirror from the right)
   determine which cells can be filled and which can be empty over all placements
   consistent with the clue and the known cells. Cells with a single possibility are
   forced; a line with no placement is a contradiction.
2. **Propagation.** Forced cells are propagated across rows and columns (only lines
   touched by a change are re-solved) to a fixed point.
3. **Probing.** At shallow search depth, each unknown cell is tried both ways under
   propagation; a contradiction fixes the cell to the other value.
4. **Search.** Depth-first search branching on whole-line placements: the line with
   the fewest consistent placements (counted by a saturating DP) is enumerated and
   each placement tried in turn, with incremental propagation after every choice.
   Single-cell branching is the fallback when every line has too many placements.

The work budget is counted in deterministic units (roughly DP table cells), never
wall time, so two executions write the same bytes. The budget is split across the
set in passes: an equal share first, then leftovers redistributed to unsolved
puzzles smallest-first. A puzzle not solved within budget is answered with its best
partial grid (unknown cells empty), which keeps the answer in the stated format.

## Results on the practice set

6 of 10 puzzles solved (all of the 15–30 tiers and the 40–50 tier), ~12 s locally
for the whole set. The 60–70 tier (random grids at ~50% density) is not solved
within budget: line reasoning and probing determine almost no cells there, and the
search tree is too large for the 60 s wall.
