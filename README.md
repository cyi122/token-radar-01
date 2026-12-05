[![token-radar-01 on make.fun](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/cyi122/token-radar-01/rank.svg)](https://make.fun/bounty/token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/cyi122/token-radar-01/reward.svg)](https://make.fun/bounty/token-radar-01)

# Token Launch Radar — make.fun "Build the best token launch radar" (token-radar-01)

A radar for token launches that have **not happened yet**: it ranks DeFi
protocols that record no token, by the implied value a token launch would
plausibly have, and gives every ranked protocol a costed farm plan.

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
  the snapshot's own figures:

  `implied_value = TVL × size multiple × category multiple × growth multiplier × maturity multiplier × chain multiplier`

  - Size: log-tiered 0.40 at $5M TVL falling to 0.15 at $100B TVL.
  - Category: median market-cap / TVL of same-category protocols whose token
    already trades (≥ 3 peers with an mcap, else the global median),
    clamped to [0.30, 1.50].
  - Growth: 1 + 0.8 × clamp(7-day TVL change, −80%, +200%).
  - Maturity: 0.55 + 0.60 × min(listing age, 1460 days) / 1460.
  - Chain: 1 + 0.03 per extra chain, capped at 1.12.
- Writes `/output/board.json` (ranked board, consecutive ranks, positive
  whole-dollar implied values in nonincreasing order, 3–12 farm steps per
  row), `/output/dashboard/` (offline static site), `/output/data.js` (the
  dashboard's data, written beside `dashboard/` as the kit's starter lays it
  out, so the dossier's text holds the dashboard's whole authored source),
  `/output/screenshots/` (3 renders) and `/output/dossier.json`, written by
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
needed). URL parameters: `?row=<slug>` opens a protocol's detail drawer,
`?watchlist=1` shows the watchlist only, `?q=<text>` prefills search,
`?sort=<implied|tvl|growth|age>` sets the sort order.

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

## Limitations

- Implied values are the model's estimates, not predictions and not
  financial advice. A protocol recording no token is not proof of a future
  launch.
- Figures, growth and token status reflect the sealed snapshot's date
  (2026-11-14) only.
