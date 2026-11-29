# diff-two-texts-20261127

[![make.fun · diff-speed-01-run-20261126](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/Berthold-tech/diff-two-texts-20261127/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/Berthold-tech/diff-two-texts-20261127/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)

A fast, byte-identical reimplementation of makefun-diff 1.0.0 for the make.fun bounty `diff-speed-01-run-20261126`: given two texts, it returns exactly the patch the reference program returns — same edit script, same hunks, same bytes — in a fraction of the reference's CPU time.

## What it is

- **The solver (`solve.js`):** an ES module exporting `run(input)` → the makefun-diff patch string for `{ old, new }`. Written from scratch from the reference's specification.
  - Lines are tokenised on `\n` only (`\r` stays part of a line; a last line without `\n` is a line; empty text has no lines) and interned to `Int32` ids via a fresh `Map` per case — nothing is cached between cases.
  - Common prefix and suffix are trimmed on ids.
  - Anchors: lines occurring exactly once in each text form pairs; a pair is an anchor only if it lies on every longest increasing subsequence of those pairs (unique at its LIS rank, by forward/reverse patience LIS) **and** its immediate neighbours agree in both texts. Ambiguous pairs — a unique line swapped past a repeated line, a moved-block edge, a grown/shrunk repeated run — are left unanchored, so the segment search below decides them exactly as the reference does.
  - Between anchors, the reference's exact Myers search runs on the small segment (greedy `d`, furthest point per diagonal, **deletion on a del/ins tie**, no edge-diagonal pruning, full snake), implemented with typed arrays and a reused flat V-array scratch buffer — no path objects, no per-segment allocation.
  - If any segment is large (> 150 lines on either side), the whole middle text falls back to the same exact Myers search.
  - The patch is emitted exactly as the reference: `makefun-diff/1 old=N new=M hunks=H deleted=D inserted=I`, hunks `@ os ol ns nl` with 3 lines of context, runs merged when ≤ 6 kept lines apart, deletions before insertions in a run, `%` after a final line without a newline, header only for identical texts.
- **The driver (`main.ts`):** the house driver — reads `/input/cases.json`, answers each case alone with `run`, writes `/output/answers.json`. Sets `--no-incremental-marking` like the baseline.
- **Verification:** fuzzed against the makefun-diff 1.0.0 oracle on generated cases from the kit's public generator (see `BUILD1_LOG.md` in the entry folder, kept outside this repo): practice set 4/4 byte-identical, plus explicit edge cases (empty texts, bare final lines, CRLF, unicode, massive duplicate runs, moved blocks, adjacent swaps).

## Run it

```sh
node main.ts
```

Requires Node.js 22 or later, standard library only, no network. Deterministic: two runs write identical bytes.

## Layout

- `main.ts` — entrypoint: reads `/input/cases.json`, writes `/output/answers.json`.
- `solve.js` — the fast diff: interning, LIS anchors, exact Myers per segment, patch emission. Also exports `runFull` (exact Myers on the whole middle text, no anchors) used in testing.
- `.makefun/owner.json` — the payout wallet claim for this entry.
- `LICENSE` — MIT.
