// Nonogram solver for make.fun's "Build the best nonogram solver" bounty (program/v1).
//
// Method: exact line solving by dynamic programming (for every line, compute which cells can be
// filled and which can be empty over all placements consistent with the clue and the known cells),
// propagated across rows and columns to a fixed point. Search branches on whole-line placements:
// pick the line with the fewest consistent placements and try each in turn, propagating after
// every choice; single-cell probing (try a cell both ways, a contradiction fixes it) runs at
// shallow depth. The budget is counted in deterministic work units (not wall time), so two runs
// write the same bytes. A puzzle not solved within budget is answered with its best partial grid
// (unknown cells empty): a validly formatted answer worth no points.
//
// I/O (kit contract): reads <input>/<id>/puzzle.txt ("<width> <height>", then one line of block
// lengths per row, then one per column; "0" for an empty clue), writes <output>/<id>/solution.txt
// (one line per row, '#' filled, '.' empty). Input/output roots come from MAKEFUN_INPUT_DIR /
// MAKEFUN_OUTPUT_DIR, defaulting to /input and /output.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

// ---------- puzzle parsing ----------

function readPuzzle(text) {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0].trim().split(/\s+/).map(Number);
  const clue = (l) => (l.trim() === '0' ? [] : l.trim().split(/\s+/).map(Number));
  const rows = lines.slice(1, 1 + height).map(clue);
  const cols = lines.slice(1 + height, 1 + height + width).map(clue);
  return { width, height, rows, cols };
}

function gridText(puzzle, grid) {
  const out = [];
  for (let y = 0; y < puzzle.height; y++) {
    let row = '';
    for (let x = 0; x < puzzle.width; x++) row += grid[y * puzzle.width + x] === FILLED ? '#' : '.';
    out.push(row);
  }
  return out.join('\n') + '\n';
}

function clueOfLine(cells) {
  const out = [];
  let run = 0;
  for (const c of cells) {
    if (c === FILLED) run++;
    else if (run > 0) { out.push(run); run = 0; }
  }
  if (run > 0) out.push(run);
  return out;
}

function sameClue(a, b) {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

function verify(puzzle, grid) {
  const { width, height, rows, cols } = puzzle;
  for (let y = 0; y < height; y++) {
    if (!sameClue(clueOfLine(grid.subarray(y * width, (y + 1) * width)), rows[y])) return false;
  }
  const col = new Int8Array(height);
  for (let x = 0; x < width; x++) {
    for (let y = 0; y < height; y++) col[y] = grid[y * width + x];
    if (!sameClue(clueOfLine(col), cols[x])) return false;
  }
  return true;
}

// ---------- exact line solving (DP) ----------
//
// For a line of n cells with block lengths b[0..k-1]:
//   A[i][j] = blocks 0..i-1 can be placed within cells [0, j), respecting known cells.
//   B[i][j] = blocks i..k-1 can be placed within cells [j, n), respecting known cells.
// A cell can be filled iff some block placement covering it is consistent with A before it and
// B after it; it can be empty iff some split point (all blocks before it in A, the rest in B)
// leaves it empty. Cells with only one possibility are forced; no placement at all = contradiction.

const MAXN = 256;
const MAXK = 130;
const W = MAXN + 1;
const A = new Uint8Array((MAXK + 1) * W);
const B = new Uint8Array((MAXK + 1) * W);
const lineCells = new Int8Array(MAXN);
const canFill = new Uint8Array(MAXN);
const canEmpty = new Uint8Array(MAXN);
const emptyPref = new Int32Array(MAXN + 1);

// Solve one line in place. `get(i)` reads cell i, `set(i, v)` writes a forced cell.
// Returns: -1 contradiction, 0 no change, 1 changed.
function solveLine(clue, n, get, set, budget) {
  const k = clue.length;
  budget.units -= (k + 1) * (n + 1) * 2;
  for (let i = 0; i < n; i++) lineCells[i] = get(i);
  emptyPref[0] = 0;
  for (let i = 0; i < n; i++) emptyPref[i + 1] = emptyPref[i] + (lineCells[i] === EMPTY ? 1 : 0);
  const fits = (s, len) => emptyPref[s + len] - emptyPref[s] === 0;

  A[0] = 1;
  for (let j = 1; j <= n; j++) A[j] = A[j - 1] && lineCells[j - 1] !== FILLED ? 1 : 0;
  for (let i = 1; i <= k; i++) {
    const len = clue[i - 1];
    const rowOff = i * W;
    const prevOff = (i - 1) * W;
    for (let j = 0; j <= n; j++) {
      let ok = 0;
      if (j > 0 && lineCells[j - 1] !== FILLED && A[rowOff + j - 1]) ok = 1;
      if (!ok && j - len >= 0 && fits(j - len, len)) {
        if (j - len === 0) ok = A[prevOff] ? 1 : 0;
        else if (lineCells[j - len - 1] !== FILLED && A[prevOff + j - len - 1]) ok = 1;
      }
      A[rowOff + j] = ok;
    }
  }
  if (!A[k * W + n]) return -1;

  B[k * W + n] = 1;
  for (let j = n - 1; j >= 0; j--) B[k * W + j] = B[k * W + j + 1] && lineCells[j] !== FILLED ? 1 : 0;
  for (let i = k - 1; i >= 0; i--) {
    const len = clue[i];
    const rowOff = i * W;
    const nextOff = (i + 1) * W;
    for (let j = n; j >= 0; j--) {
      let ok = 0;
      if (j < n && lineCells[j] !== FILLED && B[rowOff + j + 1]) ok = 1;
      if (!ok && j + len <= n && fits(j, len)) {
        if (j + len === n) ok = B[nextOff + n] ? 1 : 0;
        else if (lineCells[j + len] !== FILLED && B[nextOff + j + len + 1]) ok = 1;
      }
      B[rowOff + j] = ok;
    }
  }

  canFill.fill(0, 0, n);
  canEmpty.fill(0, 0, n);
  for (let c = 0; c < n; c++) {
    if (lineCells[c] === FILLED) continue;
    for (let i = 0; i <= k; i++) {
      if (A[i * W + c] && B[i * W + c + 1]) { canEmpty[c] = 1; break; }
    }
  }
  for (let i = 0; i < k; i++) {
    const len = clue[i];
    for (let s = 0; s + len <= n; s++) {
      if (!fits(s, len)) continue;
      const before = s === 0 ? A[i * W] : (lineCells[s - 1] !== FILLED && A[i * W + s - 1]);
      if (!before) continue;
      const after = s + len === n ? B[(i + 1) * W + n] : (lineCells[s + len] !== FILLED && B[(i + 1) * W + s + len + 1]);
      if (!after) continue;
      for (let c = s; c < s + len; c++) canFill[c] = 1;
    }
  }

  let changed = 0;
  for (let c = 0; c < n; c++) {
    if (lineCells[c] !== UNKNOWN) continue;
    if (canFill[c] && !canEmpty[c]) { set(c, FILLED); changed = 1; }
    else if (canEmpty[c] && !canFill[c]) { set(c, EMPTY); changed = 1; }
    else if (!canFill[c] && !canEmpty[c]) return -1;
  }
  return changed;
}

// ---------- line placement counting / enumeration ----------

const ways = new Float64Array((MAXK + 1) * W);
const COUNT_CAP = 4096;

// Number of placements of the clue consistent with `cells` (saturated at COUNT_CAP).
// Also leaves the counting table in `ways` for enumeration.
function countPlacements(clue, cells, n, budget) {
  const k = clue.length;
  budget.units -= (k + 1) * (n + 1);
  emptyPref[0] = 0;
  for (let i = 0; i < n; i++) emptyPref[i + 1] = emptyPref[i] + (cells[i] === EMPTY ? 1 : 0);
  const fits = (s, len) => emptyPref[s + len] - emptyPref[s] === 0;

  ways[0] = 1;
  for (let j = 1; j <= n; j++) ways[j] = cells[j - 1] !== FILLED ? ways[j - 1] : 0;
  for (let i = 1; i <= k; i++) {
    const len = clue[i - 1];
    const rowOff = i * W;
    const prevOff = (i - 1) * W;
    for (let j = 0; j <= n; j++) {
      let v = 0;
      if (j > 0 && cells[j - 1] !== FILLED) v += ways[rowOff + j - 1];
      if (j - len >= 0 && fits(j - len, len)) {
        if (j - len === 0) v += ways[prevOff];
        else if (cells[j - len - 1] !== FILLED) v += ways[prevOff + j - len - 1];
      }
      ways[rowOff + j] = v > COUNT_CAP ? COUNT_CAP : v;
    }
  }
  return ways[k * W + n];
}

// Enumerate placements (as Int8Array cell rows) using the table left by countPlacements.
function enumeratePlacements(clue, cells, n, budget) {
  const k = clue.length;
  const out = [];
  const starts = new Int32Array(k);
  const rec = (i, j) => {
    if (out.length >= COUNT_CAP || budget.units < 0) return;
    if (i === 0) {
      const row = new Int8Array(n).fill(EMPTY);
      for (let b = 0; b < k; b++) for (let c = starts[b]; c < starts[b] + clue[b]; c++) row[c] = FILLED;
      out.push(row);
      budget.units -= n;
      return;
    }
    const len = clue[i - 1];
    const rowOff = i * W;
    const prevOff = (i - 1) * W;
    // Option 1: cell j-1 empty.
    if (j > 0 && cells[j - 1] !== FILLED && ways[rowOff + j - 1] > 0) rec(i, j - 1);
    // Option 2: block i-1 ends at j.
    if (j - len >= 0) {
      let fits = 1;
      for (let c = j - len; c < j; c++) if (cells[c] === EMPTY) { fits = 0; break; }
      if (fits) {
        if (j - len === 0) {
          if (ways[prevOff] > 0) { starts[i - 1] = 0; rec(i - 1, 0); }
        } else if (cells[j - len - 1] !== FILLED && ways[prevOff + j - len - 1] > 0) {
          starts[i - 1] = j - len;
          rec(i - 1, j - len - 1);
        }
      }
    }
  };
  rec(k, n);
  return out;
}

// ---------- propagation ----------

function propagate(puzzle, grid, budget, dirtyRows, dirtyCols) {
  const { width, height, rows, cols } = puzzle;
  const rowQueue = dirtyRows ?? new Set(Array.from({ length: height }, (_, i) => i));
  const colQueue = dirtyCols ?? new Set(Array.from({ length: width }, (_, i) => i));

  const solveRow = (y) => {
    const base = y * width;
    const touched = [];
    const r = solveLine(rows[y], width,
      (i) => grid[base + i],
      (i, v) => { grid[base + i] = v; touched.push(i); },
      budget);
    for (const x of touched) colQueue.add(x);
    return r;
  };
  const solveCol = (x) => {
    const touched = [];
    const r = solveLine(cols[x], height,
      (i) => grid[i * width + x],
      (i, v) => { grid[i * width + x] = v; touched.push(i); },
      budget);
    for (const y of touched) rowQueue.add(y);
    return r;
  };

  while (rowQueue.size > 0 || colQueue.size > 0) {
    if (budget.units < 0) return 'budget';
    while (rowQueue.size > 0) {
      const y = rowQueue.values().next().value;
      rowQueue.delete(y);
      if (solveRow(y) < 0) return 'contradiction';
    }
    while (colQueue.size > 0) {
      const x = colQueue.values().next().value;
      colQueue.delete(x);
      if (solveCol(x) < 0) return 'contradiction';
    }
  }
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return 'stuck';
  return 'solved';
}

// ---------- probing ----------

function probe(puzzle, grid, budget) {
  const { width, height } = puzzle;
  let progressed = true;
  while (progressed) {
    progressed = false;
    const rowU = new Int32Array(height);
    const colU = new Int32Array(width);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (grid[y * width + x] === UNKNOWN) { rowU[y]++; colU[x]++; }
      }
    }
    const cells = [];
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const idx = y * width + x;
        if (grid[idx] === UNKNOWN) cells.push([rowU[y] + colU[x], idx]);
      }
    }
    cells.sort((a, b) => a[0] - b[0] || a[1] - b[1]);

    for (const [, idx] of cells) {
      if (grid[idx] !== UNKNOWN) continue;
      if (budget.units < 0) return 'stuck';
      const y = Math.floor(idx / width);
      const x = idx % width;
      let forced = 0;
      for (const value of [FILLED, EMPTY]) {
        const trial = grid.slice();
        trial[idx] = value;
        const st = propagate(puzzle, trial, budget, new Set([y]), new Set([x]));
        if (st === 'solved') { grid.set(trial); return 'solved'; }
        if (st === 'contradiction') forced = value === FILLED ? EMPTY : FILLED;
        if (st === 'budget') return 'stuck';
      }
      if (forced !== 0) {
        grid[idx] = forced;
        const st = propagate(puzzle, grid, budget, new Set([y]), new Set([x]));
        if (st === 'solved') return 'solved';
        if (st === 'contradiction') return 'contradiction';
        if (st === 'budget') return 'stuck';
        progressed = true;
      }
    }
  }
  return 'stuck';
}

// ---------- search ----------

const lineBuf = new Int8Array(MAXN);

function getLine(puzzle, grid, isRow, index) {
  const { width, height } = puzzle;
  const n = isRow ? width : height;
  for (let i = 0; i < n; i++) lineBuf[i] = isRow ? grid[index * width + i] : grid[i * width + index];
  return n;
}

// Find the line with the fewest consistent placements (>= 2). Returns null if every line
// is either fully determined or has more than COUNT_CAP placements.
function pickBranchLine(puzzle, grid, budget) {
  const { width, height, rows, cols } = puzzle;
  let best = null;
  const consider = (isRow, index, clue, n) => {
    let unknowns = 0;
    for (let i = 0; i < n; i++) if (lineBuf[i] === UNKNOWN) unknowns++;
    if (unknowns === 0) return;
    const count = countPlacements(clue, lineBuf, n, budget);
    if (count >= 2 && count <= COUNT_CAP && (best === null || count < best.count)) {
      best = { isRow, index, count, clue, n };
    }
  };
  for (let y = 0; y < height; y++) { getLine(puzzle, grid, true, y); consider(true, y, rows[y], width); }
  for (let x = 0; x < width; x++) { getLine(puzzle, grid, false, x); consider(false, x, cols[x], height); }
  return best;
}

function pickBranchCell(puzzle, grid) {
  const { width, height } = puzzle;
  const rowU = new Int32Array(height);
  const colU = new Int32Array(width);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (grid[y * width + x] === UNKNOWN) { rowU[y]++; colU[x]++; }
    }
  }
  let best = -1;
  let bestScore = Infinity;
  for (let y = 0; y < height; y++) {
    if (rowU[y] === 0) continue;
    for (let x = 0; x < width; x++) {
      if (grid[y * width + x] !== UNKNOWN) continue;
      const score = rowU[y] + colU[x];
      if (score < bestScore) { bestScore = score; best = y * width + x; }
    }
  }
  return best;
}

function search(puzzle, grid, budget, depth) {
  let status = propagate(puzzle, grid, budget, null, null);
  if (status === 'contradiction' || status === 'budget') return null;
  if (status === 'solved') return grid;

  if (depth <= 1) {
    status = probe(puzzle, grid, budget);
    if (status === 'solved') return grid;
    if (status === 'contradiction') return null;
    if (budget.units < 0) return null;
  }

  const { width } = puzzle;
  const branch = pickBranchLine(puzzle, grid, budget);
  if (branch) {
    getLine(puzzle, grid, branch.isRow, branch.index);
    const cellsCopy = lineBuf.slice(0, branch.n);
    countPlacements(branch.clue, cellsCopy, branch.n, budget);
    const placements = enumeratePlacements(branch.clue, cellsCopy, branch.n, budget);
    for (const placement of placements) {
      if (budget.units < 0) return null;
      const child = grid.slice();
      const dirtyRows = new Set();
      const dirtyCols = new Set();
      for (let i = 0; i < branch.n; i++) {
        const idx = branch.isRow ? branch.index * width + i : i * width + branch.index;
        if (child[idx] === UNKNOWN) {
          child[idx] = placement[i];
          if (branch.isRow) dirtyCols.add(i); else dirtyRows.add(i);
        }
      }
      const st = propagate(puzzle, child, budget, dirtyRows, dirtyCols);
      if (st === 'solved') return child;
      if (st === 'contradiction' || st === 'budget') continue;
      const solved = search(puzzle, child, budget, depth + 1);
      if (solved) return solved;
    }
    return null;
  }

  // Fallback: single-cell branching.
  const cell = pickBranchCell(puzzle, grid);
  if (cell < 0) return null;
  const cy = Math.floor(cell / width);
  const cx = cell % width;
  for (const value of [FILLED, EMPTY]) {
    if (budget.units < 0) return null;
    const child = grid.slice();
    child[cell] = value;
    const st = propagate(puzzle, child, budget, new Set([cy]), new Set([cx]));
    if (st === 'solved') return child;
    if (st === 'contradiction' || st === 'budget') continue;
    const solved = search(puzzle, child, budget, depth + 1);
    if (solved) return solved;
  }
  return null;
}

function solvePuzzle(puzzle, unitBudget) {
  const budget = { units: unitBudget };
  const grid = new Int8Array(puzzle.width * puzzle.height);
  const solved = search(puzzle, grid, budget, 0);
  const used = unitBudget - budget.units;
  if (solved && verify(puzzle, solved)) return { grid: solved, solved: true, used };
  const partial = new Int8Array(puzzle.width * puzzle.height);
  propagate(puzzle, partial, { units: unitBudget }, null, null);
  return { grid: partial, solved: false, used };
}

// ---------- main ----------

const inputDir = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// Deterministic work budget for the whole set. One unit is roughly one DP table cell; calibrated
// locally so the practice set finishes well inside the 60 s wall on one CPU.
const TOTAL_UNITS = 900_000_000;

const ids = readdirSync(inputDir).sort();
const puzzles = ids.map((id) => ({
  id,
  puzzle: readPuzzle(readFileSync(join(inputDir, id, 'puzzle.txt'), 'utf8')),
}));

// Pass 1: equal share each. Later passes redistribute leftover units to unsolved puzzles,
// smallest first (a smaller puzzle is likelier to finish with a modest top-up), split by area.
const results = new Map();
let spent = 0;
const pass1Share = Math.floor(TOTAL_UNITS / puzzles.length);
for (const { id, puzzle } of puzzles) {
  const r = solvePuzzle(puzzle, pass1Share);
  results.set(id, r);
  spent += r.used;
}
for (const areaCap of [900, 2500, Infinity]) {
  const group = puzzles.filter(({ id, puzzle }) =>
    !results.get(id).solved && puzzle.width * puzzle.height <= areaCap);
  if (group.length === 0 || spent >= TOTAL_UNITS) continue;
  const remaining = TOTAL_UNITS - spent;
  const areaSum = group.reduce((s, p) => s + p.puzzle.width * p.puzzle.height, 0);
  for (const { id, puzzle } of group) {
    const share = Math.floor(remaining * (puzzle.width * puzzle.height) / areaSum);
    if (share <= 0) continue;
    const r = solvePuzzle(puzzle, share);
    spent += r.used;
    if (r.solved) results.set(id, r);
  }
}

for (const { id, puzzle } of puzzles) {
  mkdirSync(join(outputDir, id), { recursive: true });
  writeFileSync(join(outputDir, id, 'solution.txt'), gridText(puzzle, results.get(id).grid));
}
