# LP(153): prescribed-compression search

Target: Legendre pairs (a, b) of length L = 153 = 9 · 17 whose 9-compressions are
A = δ + 3χ₁₇ and B = δ − 3χ₁₇ (χ₁₇ the quadratic character mod 17, δ the indicator of 0).
This is the p = 17 case of Kotsireas's prescribed-compression conjecture for L = 9p; the
p = 13 case (L = 117) was settled by Blackthorn (2026, doi:10.5281/zenodo.23289581).

The search runs in two stages, both in `lp9p.c` for any prime p ≡ 1 (mod 4), and both
validated against Blackthorn's published counts for p = 13 before being run for p = 17.

## Family 1 (first): rows fixed by the multiplier u

u is the unit with u ≡ −1 (mod p), u ≡ 1 (mod 9): 64 for p = 13, **118 for p = 17**.
Blackthorn's 117 pair has this symmetry; requiring it makes the family finite enough to
search exhaustively.

### Stage P: parent compressions (length 3p = 51)

X = comp₃ₚ(a), Y = comp₃ₚ(b). In CRT coordinates j ↔ (j mod p, j mod 3), column r of X is
(X_j : j ≡ r mod p) ordered by j mod 3. u maps column r to −r, so columns r and −r are equal
and a row is determined by column 0 and columns 1..(p−1)/2.

- Column sums are fixed: A_r for X, B_r for Y. A column with sum ±3 has 10 choices from
  {−3, −1, 1, 3}; column 0 (sum 1) has 12.
- Normalization (Blackthorn's norm lemma, mod 16): one row's column 0 has squared norm 11,
  the other's 3 or 19. The lemma's arithmetic also holds for p = 17 (16 mirrored column
  pairs contribute 96 ≡ 0 mod 16; 2L − 4 = 302 ≡ 14 mod 16). With shifts by p, reversal and
  a decimation that swaps rows, column 0 is (−1, −1, 3) in X and (−1, 1, 1) or (−3, 1, 3) in Y.
- Necessary conditions, both exact:
  - PSD_X(k) ≤ 2L + 2 at every k (PSD_a(3k) = PSD_X(k), and PSD_b ≥ 0).
  - PAF_X(s) + PAF_Y(s) = −6 for s ≠ 0 and 2L − 4 for s = 0.
- Rows are filtered individually, hashed on their PAF vectors, and joined; every hash match
  is re-checked on the full PAF.

Candidates: 10^((p−1)/2) per row kind: 10⁶ for p = 13, 10⁸ for p = 17.

**Validated on p = 13:** 3360 normalized parent pairs, 2448 with Y column 0 (−1, 1, 1) and
912 with (−3, 1, 3), exactly Blackthorn's census (Prop. 4.2). Runtime 0.6 s.

### Stage L: lifts to length 9p

A lift of X fixes, in each fiber {j, j+3p, j+6p} with X_j = ±1, which entry is the odd one
(the phase z_j). u-invariance ties z_{uj} = z_j + q_j, where uj ≡ j′ + 3p·q_j (mod 9p), so
there is one phase per orbit {j, uj} of free fibers.

- The kernel K = ⟨shift a by 3p, shift b by 3p, common decimation by 1 + 3p⟩ ≅ (Z/3)³ fixes
  both compressions and acts freely, so two phases of a (one fiber pair differing mod 3) and
  one phase of b are set to 0: 27 times fewer lifts with nothing lost.
- Each lift is filtered by PSD_a(k) ≤ 2L + 2 at every k not divisible by 3 (the others are
  fixed by the parent), with the DFT updated incrementally as phases change.
- Lifts of a and b are joined per parent pair on exact PAF (b keyed by −2 − PAF_b); every
  match is re-checked as a Legendre pair.

Parent pairs are reduced to one normalized representative per equivalence class (least image
under a common unit, independent reversals and shifts by 0, p, 2p), and the row with more
phase variables gets the two pins.

**Validated on p = 13** (`./test117.sh`, about 2 minutes on 8 cores):
- 3360 normalized parent pairs (2448 + 912) and 356 classes (204 of 12, 152 of 6 normalized
  pairs), Blackthorn's Proposition 4.2 and Section 4;
- stage L over all normalized pairs finds 12 pairs, one per normalized pair of the single
  class; over the 356 representatives it finds exactly one, in class 187, Blackthorn's
  Theorem 5.3; all are equivalent to his displayed pair;
- 6.7 × 10⁹ lift states in 101 s, 6.6 × 10⁷ states/s (his pinned run: 7.1 × 10⁹).

## LP(153) numbers (multiplier-118 family)

| | p = 13 (117) | p = 17 (153) |
|---|---|---|
| candidate rows per kind | 10⁶ | 10⁸ |
| rows passing PSD (X / Y kinds) | 10,827 / 18,499 / 5,265 | 328,759 / 506,747 / 155,871 |
| normalized parent pairs | 3360 | 28,696 |
| equivalence classes | 356 | 2222 (857 of 8, 1365 of 16) |
| stage P time | 0.6 s | 6 s |
| stage L lift states | 6.7 × 10⁹ | 6.85 × 10¹² (largest class 3.1 × 10¹⁰) |
| stage L time, 8-core laptop | 1.7 min | ≈ 29 h (estimated from the 117 rate) |

Stage L for 153 is an exhaustive, definite answer for the family in about a day of laptop
time, a few hours on a large cloud VM, or less on DCP with each class (or phase range of a
large class) as a slice.

## Performance notes

- Stage P is cheap: column contributions to each DFT are precomputed, so a candidate costs
  ~9 complex adds per frequency until the first frequency that fails.
- Stage L is the expensive part: 3^(f−2) + 3^(g−1) lifts per parent pair, f, g the numbers of
  phase variables. It is embarrassingly parallel by parent pair and by phase range, which is
  exactly a DCP slice: (parent pair, range of phases), with the same relay, records and join.
- For the GPU port: Gray-code order over phases (one variable changes per step), one complex
  add per frequency per step for both positions of a fiber pair; frequencies ordered by how
  often they reject; the existing WGSL walker generalizes directly (a variable moves two
  positions instead of one).

## Family 2 (later): the full prescribed space

Without the multiplier, the space is about 10⁷ times the LP(117) prescribed space. The exact
compressed join applies there too: measured on the 117 stage-1 lists, only 0.63% of A
survivors (0.34% of A's stage-2 states) and 0.36% of B survivors (0.21% of B's states) have
any compatible partner. A full-space 153 search should join compressions first and expand
only partnered survivors.

## On DCP

- `lp9p-work.js`: stage L as a self-contained DCP work function (port of `lp9p.c` lifts). A slice is
  one class, the whole of its smaller lift family, and a range (fixed top phases) of its larger family;
  it joins inside the slice and returns only counts and any pairs. JS speed: 5 × 10⁶ states/s per core
  (64% of the C); `node test117-js.js` checks all 356 classes of 117 (one pair, class 187) and class 187
  cut into 9 slices (the pair in exactly one).
- `plan9p.js`: deterministic slice plan, served by the relay (`MODE=lift`).
  LP(153): 11,688 slices of at most 2.3 × 10⁹ states, 9.05 × 10¹² states in all (1.32× the unsliced
  work, from recomputing small families), about 500 CPU-core-hours.

### WebGPU

`lp9pWork(slice, { device })` walks the lifts on the GPU: low 9 phases in Gray order inside a thread, the rest
from the block number, f32 with the bounds widened by 1.0; every hit is decoded and checked again in f64 against
the exact bounds, so GPU and CPU give identical counts and pairs (all 356 classes of 117, 10 ledger slices of 153).
About 10 to 16 s per 153 slice on an Apple M-series laptop GPU (9x one CPU core); half of that is host work on the
~250k small-family survivors (exact PAF and keys). The relay's work function takes a mode argument ("gpu" or
"cpu"); a GPU job sets `requirements.environment.webgpu`, and falls back to the CPU if the device fails.

Tests: `node test-quick.js` (17 s: CPU vs saved 117 references incl. the pair, GPU vs CPU in headless Chrome),
`node test117-js.js` (full 117 CPU, ~3.5 min), `node test_gpu.js [117|153]` (full GPU, ~4 and ~2 min).

## Status (2026-11-17): the multiplier families are closed; the census runs next

Family 1 finished on DCP (all 11,688 slices, no pair). Blackthorn then proved that no row of a prescribed
LP(153) has a nontrivial affine symmetry (doi:10.5281/zenodo.23679164): multiplier 52 by the prime-square
obstruction, 35, 118 and 152 by exhaustive one-row searches. Our run is the both-rows-118 subcase of his and
agrees with it. Note also that ordinary LP(153) exist (307 is prime); only the prescribed case is open.

## Phase 2: the parent census, no symmetry (`lp9c.c`, `lp9c-work.js`)

Every prescribed pair compresses to a parent pair (X, Y) of length M = 3p with the column sums A, B, PSD ≤ 2L + 2
at every k with 3 ∤ k, and PAF_X + PAF_Y = T (2L − 4 at 0, −6 else). The census lists all of them. If it is
empty, no prescribed pair exists; if not, it is the exact input of the lift phase.

- **Split by the ±3 entries.** PAF at 0 gives n3(X) + n3(Y) = (3p − 1)/2 (25 at p = 17, odd), and the row swap
  (a, b) → (b∘v, a∘v), χ(v) = −1, exchanges the counts, so X is the row with n3 ≤ (3p − 3)/4. Low side: A rows,
  n3 ≤ 12, 4.1 × 10¹³ raw. High side: B rows, 13 ≤ n3 ≤ 25, 6.4 × 10¹⁶ raw. Rows with n3 > 25 have mean PSD
  above 308 and cannot occur.
- **Canonical rows.** H = {j → wj + pc : χ(w) = 1} (order 6(p − 1)/2 = 48) acts on a row as a rotation of the
  residue and non-residue columns (powers of g = ρ²) times S3 on t. A row is enumerated only if its digit vector
  (col 0, residue columns, non-residue columns) is least in its orbit; the outer half is tested once per outer,
  the inner half only under the outer's stabilizer. High side after reduction: 1.33 × 10¹⁵ nominal states.
- **Early bound.** A column moves D(k) by at most 6 (its 3-point DFT has norm 0, 12 or 36), so a partial row with
  |D(k)| > √lim + 6·(columns left) is cut with its subtree. Same survivors, about 3× faster.
- **3-compression test.** (2.1) with d = 3: the squared norms of the two rows' mod-3 sums add to 2L − 2M + 2
  (206), so 206 − |s|² must be a sum of three odd squares with sum 1. Keeps about half.
- **Keys.** Survivors are keyed by the least image of PAF_X (low) or T − PAF_Y (high) under s → ws, χ(w) = 1, as
  two 32-bit hash lanes so C and JS agree. Any multiplier relating the rows leaves the key unchanged; every key
  match is re-checked on the full PAF for every w, and pairs are reported as (X, Y∘w).

**Validated:** p = 5 gives 79 classes, exactly a brute force with no reductions (`brute-parents.py: : all A × B
rows, exact PAF join, least images). p = 13 full census (about 18 CPU-minutes): 210,732 parent pairs in 104,997
classes, containing all 356 classes of the 118-type census (`reps13.txt`) and class 187, the parent of
Blackthorn's 117 pair. `node test-census.js` checks the JS work function against `lp9c enum` byte for byte.

**p = 17 numbers.** 25,003,038 canonical high-side outers (`census17B.blocks.txt`, from `lp9c plan`), cut by
`planc.js` into 11,147 slices of about 2,000 outers (~5 min on a fast core). Measured on 153 samples: about
0.11 C-seconds / about 0.2 JS-seconds and 25 to 130 kept records per outer, so about 1,400 JS core-hours and
about 2 × 10⁹ high-side records, 30 to 50 GB. WebGPU (Apple M-series, `test-census-gpu.js`): 3 to 7.5 ms per
outer, a full slice in 12.5 s against 694 s on one (shared) CPU core, so about 40 GPU-hours in all.

**WebGPU path.** `lp9cWork(slice, { device })`: the host picks canonical outers and their base sums; the GPU
gives each outer 10⁵ threads (first 5 inner digits from the thread id) that walk the last 3 in f32 with the
n3 window, the early bound and the PSD limit all widened by 0.5; each hit is re-walked on the host in f64 with
the CPU's order of additions, then canonicity, the 3-compression test and the key. GPU and CPU records are
identical (p = 5, 13, 17). A batch whose hits overflow the buffer is redone on the CPU.

**Pipeline.** The relay (`relay/server.js`) with `MODE=census` serves the plan and `/workfn`; results carry base64 records, which
it checks against the slice and appends to `records/XX.bin` by the top key byte. `deploy-census.js` deploys
operator batches (`--count`, `--price`, `--group`) through the same reservations as the page. Final join, on a
machine with RAM for the high-side keys (~8 B each): `lp9c lowjoin 17 A 0 12 0 1200000000 records/ low.bin`
(regenerates the low side and keeps only key hits), then `lp9c join 17 low.bin records/ pairs.txt` and
`lp9c sym 17 pairs.txt | sort -u` for the classes.
