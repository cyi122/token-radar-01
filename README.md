[![token-radar-01 on make.fun](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/cyi122/token-radar-01/rank.svg)](https://make.fun/bounty/token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/cyi122/token-radar-01/reward.svg)](https://make.fun/bounty/token-radar-01)

# Token Launch Radar — make.fun "Build the best token launch radar" (token-radar-01)

A radar for token launches that have **not happened yet**: it ranks DeFi
protocols that record no token, by the expected value of a token launch —
a launch value fitted from the snapshot's own tokenised peers, multiplied
by fitted ridge-logistic launch odds — and gives every ranked protocol a
farm plan whose economics are netted to the dollar under one stated
scenario. The dashboard ("FATHOM") leads with the validation evidence:
every model term had to earn its place on two held-out tests, and the
rejections are printed, not hidden.

## What it does

- Reads the sealed DefiLlama snapshot at `/input/snapshot.json` (758
  protocols, TVL ≥ $5,000,000, `as_of` 2026-11-14). The snapshot carries the
  house's own `watchlist` of 40 slugs; every one of them is covered by the
  board, as the gate requires.
- Detects which protocols already have a token (snapshot token fields:
  `gecko_id` / `symbol` / `mcap_usd`, plus a curated backstop list).
- Excludes wrapped, staked and bridged products of tokens that already trade,
  plus exchanges and chains themselves — except where the house's own
  watchlist names a protocol anyway (the list is authoritative for
  coverage; five of its 40 sit in categories the model otherwise excludes).
- Values every remaining protocol with a reproducible model built only from
  the snapshot's own figures, in two halves that are each validated out of
  sample before use:

  `implied_value_usd = expected value = launch_value × launch_odds`

  - Launch value: a log-log size curve `log(market cap) = a + b × log(TVL)`
    fitted on the snapshot's priced peers (protocols whose token trades
    with a recorded market cap). Three curve forms (flat, ordinary least
    squares, Huber-robust) compete on walk-forward and leave-one-out
    held-out miss; the winner prices every candidate.
  - Term admission: candidate adjustment terms (category, growth,
    maturity, chain count, and a placebo control) are admitted only if
    each improves **both** held-out misses by at least 1%. In this build
    one of five candidate terms was admitted (the placebo control was rejected), and the full
    ablation table is baked into the dashboard as evidence.
  - Launch odds: a ridge-logistic model (72 standardised features,
    λ=30, IRLS, no baked coefficients) fitted at run time on the 483
    candidate-type protocols — the snapshot minus the board-excluded
    product types, i.e. the population candidates come from. Features
    cover TVL, age, 7d change, chains, name/slug form, category/family
    aggregates, five shrunk target encodings (recomputed inside each
    CV training fold) and seven interactions. `gecko_id`, `symbol` and
    `mcap_usd` define the tokenised label and are never features; a
    tokenised same-family sibling is flagged in a row's signals but
    never scored. Repeated seeded stratified 10-fold CV (5 repeats),
    each population trained and scored on itself: candidate-type 483 —
    AUC 0.834, Brier 0.161 (old cohort model on the same folds
    0.765/0.187); all 758 — AUC 0.813, Brier 0.176 (cohort
    0.718/0.207). Odds are cross-sectional tokenisation propensity, not
    P(launch | tokenless today) and not a launch-date promise.
  - Uncertainty: a P25–P75 value band from the curve's held-out residuals
    (measured coverage printed on the page) and a per-row rank range from
    200 seeded bootstrap refits.
  - Farm economics: under one stated scenario (launch pool, competing
    capital, gas and time costs all printed on the page), each plan is
    netted to the dollar and rated WORTH IT / MARGINAL / SKIP; the
    dashboard's sliders re-run the verdicts live under other assumptions.
  - A ledger accounts for all 758 snapshot protocols in named lanes —
    ranked, priced peers, tokenised without a market cap, excluded
    products (with reasons), below the TVL floor — so nothing is silently
    dropped.
- Writes `/output/board.json` (ranked board, consecutive ranks, positive
  whole-dollar implied values in nonincreasing order, 3–12 farm steps per
  row), `/output/dashboard/` (offline static site), `/output/data.js` (the
  dashboard's data, written beside `dashboard/` as the kit's starter lays it
  out, so the dossier's text holds the dashboard's whole authored source),
  `/output/screenshots/` (4 renders) and `/output/dossier.json`, written by
  `buildDossier` from `vendor/makefun-board.ts` — byte for byte what the
  scorer rebuilds from the output.
- Two clean runs produce byte-identical outputs. Node 22 standard library
  only — nothing to install, no network at run time.

## How to run it

```sh
# Against the kit's sealed snapshot:
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <kit>/input/snapshot.json

# Check an existing output directory against the gate rules:
node main.ts --check --output-dir out
```

Then open `out/dashboard/index.html` in a browser (works offline, no server
needed). URL parameters: `?row=<slug>` opens a protocol's detail drawer
(with its position plotted on the size curve), `?watchlist=1` shows the
watchlist only, `?q=<text>` prefills search,
`?sort=<implied|launch|odds|tvl|net|growth|age>` sets the sort order,
`?verdict=<WORTH IT|MARGINAL|SKIP>` filters by farm verdict.

## Files

- `main.ts` — the whole program (Node 22 stdlib only).
- `vendor/makefun-board.ts` — make.fun's dossier library, copied byte for
  byte from the competition kit.
- `dashboard/` — authored dashboard files copied into `/output/dashboard/`
  (`index.html`, `styles.css`, `app.js`; the page reads `../data.js`).
- `screenshots/` — entrant-captured renders copied into
  `/output/screenshots/`.
- `package.json` / `package-lock.json` — no dependencies; present so the
  submission bundle carries them.
- `makefun-run.json` — run record written by `main.ts` on each build.
- `LICENSE` — MIT.

## Checks

`node main.ts` runs the gate checks on every build and exits non-zero if
any fails: row count 100–4,000; unique slugs; consecutive ranks; implied
values positive integers, strictly decreasing, within the $100T cap; farm
steps 3–12 per row, 20–600 characters each once trimmed; every slug of the
snapshot's watchlist covered; board.json ≤ 8 MiB; dashboard ≤ 4 MiB /
≤ 400 files with no external dependencies; screenshots 3–4 files, each
≤ 512 KiB, long side ≤ 1,440 px, short side ≥ 800 px; dossier.json
≤ 1.5 MiB and byte-identical to a fresh `buildDossier` of the output.
Four further self-checks cover the v4 model: expected value equals
launch × odds on every row with the band containing the row; farm verdict
arithmetic (net = gross − cost, labels matching the stated thresholds);
at least three model-reading signals on each of the top 25 rows; and the
758-protocol ledger summing exactly to the snapshot count.

## Limitations

- Implied values are the model's estimates, not predictions and not
  financial advice. A protocol recording no token is not proof of a future
  launch, and launch odds are cross-sectional tokenisation propensity
  among peers (right-censoring applies), not a launch probability over
  any stated horizon.
- Figures, growth and token status reflect the sealed snapshot's date
  (2026-11-14) only.
