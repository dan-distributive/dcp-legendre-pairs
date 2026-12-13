# dcp-legendre-pairs

A crowd-sourced, crowd-funded search for Legendre pairs of length 153 on [DCP](https://docs.dcp.dev/).

- **The app:** <https://legendre153.dcp.dev>. Pick a piece of the search space, sponsor it, and watch it being searched.
- **The story:** [Crowd-sourced, crowd-funded science](https://people.distributive.network/dandesjardins/crowdfunded-science/).
- **The maths:** [search/ALGORITHM.md](search/ALGORITHM.md).

The search tests a conjecture of Ilias Kotsireas (Wilfrid Laurier University) on two ±1 sequences of length
153 = 9 × 17. This phase is a census: it lists every compressed pair that a solution could come from, about
1.33 × 10¹⁵ candidates in 11,147 slices.

## The shape of the job

Most of this repository is not about Legendre pairs. It is a pattern you can reuse for any search that splits into
independent pieces.

| Part | File | What it does |
|---|---|---|
| Plan | `search/planc.js` | Cuts the space into numbered slices. Slice *n* always names the same range. |
| Work function | `search/lp9c-work.js` | Searches one slice, on the GPU (WebGPU) or the CPU, with the same records either way. |
| Relay | `search/relay/server.js` | Reserves slices, serves the work function, receives results, keeps the map, leaderboard and pool. Plain Node.js, no packages. |
| Page | `web/index.html` | The map, the reservation, the sponsor's logo, and the job launch from the visitor's own DCP wallet. One file, no build step. |

How a sponsored search runs:

1. A visitor picks squares on the map, CPU or GPU mode, a name and optionally a logo. The page reserves the squares on
   the relay, which answers with the slices and a token for that reservation.
2. The page launches a DCP job with those slices. The visitor's wallet pays for it. Each input is a few numbers
   (which range to search), so there is no data to download.
3. Workers run the slices and send each result straight to the relay with
   [`job.setResultStorage`](https://docs.dcp.dev/advanced/data-uri.html), so results do not pass through the
   DCP scheduler.
4. The relay checks the token and the range, files the records on disk, colours the square and updates the leaderboard
   and the pool. Squares whose job stops reporting are released for someone else.

## Try it

Node.js 20 or newer and a C compiler. OpenMP is optional.

```sh
make -C search               # the C reference programs
npm test                     # JavaScript against C, then a full trip through the relay (under a minute)

npm run relay                # a local relay on port 8090
npm run web                  # in a second terminal: the page on http://localhost:8080
```

On any host other than `legendre153.dcp.dev` the page talks to `http://localhost:8090`; add `?relay=https://...` to
point it elsewhere. A local relay is enough to explore the page, but workers on other machines cannot send results
to it.

To compare the GPU and CPU paths in headless Chrome: `npm install`, then `node search/test-census-gpu.js`.

## Make your own

1. Write a plan and a work function for your problem, and put them in place of `planc.js` and `lp9c-work.js`.
2. In `relay/server.js`, change `sliceOut()` (what a slice looks like), `store()` (how a result is checked against its
   slice and stored) and, if you have a prize, `isPair()` and `pool()`.
3. Run the relay on a server with HTTPS and a disk. Set `TOKEN` (the operator's secret, never published), `DATA_DIR`,
   `MODE=census`, `POOL_RATE` and `COST_PER_SLICE`. Put a reverse proxy with rate limits in front of it.
4. Create a compute group. Its workers must allow your relay's origin for `sendResults`, or uploads are refused.
5. Change the text, the relay address, the job identity key and the compute group in `web/index.html`.

The decorations on the map are replaceable through `window.LP_THEME`.

If you would like help, write to Dan Desjardins at dan@distributive.network.

## Good to know

- **The credentials in the code are public on purpose.** The job identity key in `web/index.html` and the compute group
  `legendre153:jointhehunt` let anyone launch or join this search. The key only names the creator of the job; the
  account that pays is the one the visitor picks in their wallet. The relay's `TOKEN` is not in this repository.
- **What the relay trusts.** It accepts a result only with a token for that slice, and checks the range and the record
  count. It does not recompute the slice. Any slice can be checked later with `lp9c enum`, and the final join
  rechecks every match exactly. A reported pair of length 153 is always verified before it counts.
- **The prize pool is a tally today.** It is 5% of the credits paid for completed slices. A census slice cannot hold a
  whole pair, so the pool grows now and is meant for the next phase, which searches the census for pairs. Payouts
  are not built yet.
- **If you offer a prize**, check the contest and gaming rules where you and your sponsors live.

## Layout

- `search/lp9c.c`, `lp9c-work.js`, `planc.js`: the census (current phase). `test-census*.js` are its tests.
- `search/lp9p.c`, `lp9p-work.js`, `plan9p.js`: the first phase, the family with multiplier 118. Finished, no pair.
  Tests: `test117.sh`, `test117-js.js`, `test-quick.js`, `test_gpu.js`.
- `search/deploy-census.js`: the operator's command-line launcher.
- `search/*.blocks.txt`, `reps*.txt`, `ref*.json`: plan inputs and saved references.

## Credits

The compression method and the conjecture are by Ilias Kotsireas and colleagues. Blackthorn settled length 117
([doi:10.5281/zenodo.23289581](https://doi.org/10.5281/zenodo.23289581)) and proved that no prescribed pair of length
153 has a symmetry ([doi:10.5281/zenodo.23679164](https://doi.org/10.5281/zenodo.23679164)), which is why this phase
is a census without one.

MIT licence, Copyright (c) 2026 Distributive Corp.
