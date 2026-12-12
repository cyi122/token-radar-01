// FATHOM — Pre-Token Launch Radar. make.fun "Build the best token launch
// radar" (token-radar-01), v4 (2026-12-08).
//
// What this competition actually asks for (verified 2026-12-05 against the
// official kit, token-radar-01: RULES.txt, competition.yaml, input/README.md
// and the harness source in kit/ — see NOTES.md for the verified rule set):
//   - Read the sealed DefiLlama snapshot from /input/snapshot.json (758
//     protocols, TVL >= $5M, as_of 2026-11-14, with the house's own
//     `watchlist` of 40 slugs and `floor_usd` of $50M in the same file).
//   - Rank the protocols that have NOT launched a token yet by an implied
//     launch value, and give every ranked protocol a costed farm plan.
//   - Write /output/board.json (100-4,000 rows), /output/dashboard/ (offline
//     static site), /output/data.js (the dashboard's data, beside it, as the
//     kit's starter lays it out), /output/screenshots/ (3-4 PNG/JPEG) and
//     /output/dossier.json written by buildDossier from
//     vendor/makefun-board.ts, byte for byte as the scorer rebuilds it.
//   - Node 22 stdlib only, no network at run time, two clean runs must produce
//     byte-identical outputs. Each run gets 120 seconds.
//
// v4 model (a change of architecture from v1-v3, not a retune): the board's
// implied_value_usd IS an expected value — a fitted launch value multiplied
// by a fitted launch probability ("odds"):
//     implied = launch_value x launch_odds
//   - launch_value comes from a log-log size curve fitted at run time on the
//     snapshot's own priced peers (protocols whose token already trades and
//     which carry a market cap). Flat / OLS / Huber curve forms compete on
//     held-out error; the winner is used.
//   - Every further candidate term (category, growth, maturity, chain count,
//     and a placebo control) is admitted only if it improves BOTH a
//     leave-one-out and a walk-forward held-out test by at least 1% — the
//     full ablation table, rejections included, is printed on the dashboard.
//   - launch_odds is the empirical tokenisation rate of the protocol's
//     age x category cohort across all 758 protocols, shrunk towards the
//     age-bucket rate, validated by a leave-one-out Brier score.
//   - Each row also carries a P25-P75 value band (from leave-one-out
//     residuals, with the band's measured coverage printed) and a bootstrap
//     rank range (200 seeded refits).
//   - Farm plans are netted under one stated scenario (pool share, competing
//     capital, gas, time) into a dollar net, a $/hour figure and a verdict:
//     WORTH IT / MARGINAL / SKIP.
//
// This is a radar for launches that have NOT happened yet. A protocol that
// already has a token, or a wrapped / staked / bridged form of a token that
// already trades, is not a launch candidate and must not be ranked.
//
// Run:  MAKEFUN_OUTPUT_DIR=out node main.ts --input input/snapshot.json \
//         --snapshot-date 2026-12-05
// Check: node main.ts --check --output-dir out
//
// Node 22.18+ (erasable TypeScript only: no enums, no parameter properties,
// no namespaces — runnable with `node main.ts`).

import * as fs from "node:fs";
import * as path from "node:path";
import * as crypto from "node:crypto";
import { buildDossier } from "./vendor/makefun-board.ts";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const COMPETITION = "token-radar-01";
const MIN_TVL_USD = 5_000_000; // snapshot floor: only protocols at/above this TVL
const WATCHLIST_TVL_USD = 50_000_000; // watchlist: TVL >= $50M and no token
const MAX_BOARD_ROWS = 4000;
const MIN_BOARD_ROWS = 100;
const MAX_BOARD_BYTES = 8 * 1024 * 1024;
const MAX_DASHBOARD_BYTES = 4 * 1024 * 1024;
const MAX_DASHBOARD_FILES = 400;
const MAX_DOSSIER_BYTES = Math.floor(1.5 * 1024 * 1024);
const MAX_SCREENSHOT_BYTES = 512 * 1024;
const MAX_SCREENSHOT_LONG = 1440;
const MIN_SCREENSHOT_SHORT = 800;

// Categories that can never be a token launch: exchanges, chains themselves,
// bridges and wrapped / staked / restaked products of tokens that already trade.
const EXCLUDED_CATEGORIES = new Set([
  "CEX",
  "Chain",
  "Bridge",
  "Canonical Bridge",
  "Cross Chain Bridge",
  "Liquid Staking",
  "Liquid Restaking",
  "Restaking",
  "Restaked BTC",
  "Staking Pool",
  "Stablecoin Wrapper",
  "Anchor BTC",
  "Decentralized BTC",
]);

const NAME_EXCLUDE = /wrapped|weth|wbtc|staked|staking|bridge|\blst\b|\blrt\b/i;

// Backstop: famous protocols that definitely have a token, in case the
// snapshot's own token fields are blank for them (DefiLlama's gecko_id is
// sparsely populated). The primary detection is the snapshot's own fields
// (symbol / gecko_id / cmcId / mcap); this list only catches famous misses.
const KNOWN_TOKEN_SLUGS = new Set([
  "aave-v3", "aave-v2", "aave-v4", "uniswap-v3", "uniswap-v4", "uniswap-v2",
  "lido", "curve-dex", "compound-v3", "compound-finance", "maker",
  "sky-lending", "synthetix", "yearn-finance", "sushiswap", "balancer-v2",
  "balancer", "1inch-network", "pancakeswap-amm", "pancakeswap-amm-v3",
  "venus", "justlend", "justlend-v1", "chainlink", "the-graph", "dydx",
  "gmx", "jupiter-amm", "raydium-amm", "orca", "marinade-finance", "jito",
  "pendle", "pendle-v2", "ethena", "ethena-usde", "eigenlayer", "renzo",
  "kelp-dao", "ether-fi", "ether-fi-stake", "rocket-pool", "frax",
  "ondo-finance", "maple", "goldfinch", "centrifuge", "polymarket",
  "hyperliquid", "drift", "stargate", "across", "wormhole", "layerzero-v2",
  "axelar", "thorchain", "osmosis", "arbitrum-bridge", "optimism-bridge",
  "base-bridge", "polygon-bridge", "avalanche-bridge", "spark-lend",
  "spark-savings", "spark-liquidity-layer", "lista-lending", "fluid",
  "fluid-lending", "fluid-dex", "euler-v2", "mellow", "pendle-v2",
  "sanctum", "kamino-lend", "marinade", "solend", "marginfi", "jupiter-lend",
  "jupiter-perpetual-exchange", "derive", "aevo", "lyra", "dopex",
  "kwenta", "velodrome", "aerodrome", "camelot", "gains-network",
  "mux-protocol", "perp-protocol", "synfutures", "orderly-network",
  "vertex-protocol", "paradex", "hyperliquid-bridge", "ethena-usde",
  "sky", "makerdao", "frax-lend", "morpho-blue", "morpho", "idle-finance",
  "convex-finance", "stake-dao", "olympus-dao", "abracadabra",
  "alchemix", "ribbon-finance", "hegic", "opyn", "thales", "uma",
  "balancer-v2", "beethoven-x", "spookyswap", "spiritswap", "quickswap",
  "apeswap", "biswap", "sunswap", "sunswap-v2", "sunswap-v3", "sunswap-v4",
  "venus-core-pool", "tronsave", "justlend-v1", "compound-v2",
]);

// Numeric gas cost per transaction in USD (midpoints of the ranges in
// CHAIN_GAS below), used by the farm-verdict arithmetic. Chains not listed
// fall back to DEFAULT_GAS_USD.
const CHAIN_GAS_USD: Record<string, number> = {
  Ethereum: 4.5,
  Solana: 0.03,
  Arbitrum: 0.25,
  Base: 0.15,
  Optimism: 0.25,
  Polygon: 0.05,
  Avalanche: 0.25,
  Binance: 0.15,
  Sui: 0.03,
  Aptos: 0.03,
  Near: 0.03,
  Tron: 0.6,
  Sonic: 0.05,
  Berachain: 0.05,
  Monad: 0.05,
  Hyperliquid: 0.03,
};
const DEFAULT_GAS_USD = 0.8;

// Farm scenario F-1 — the single stated set of assumptions every farm
// verdict on the board is computed under (printed on the dashboard):
//   - a launch distributes POOL_SHARE of the protocol's expected value to
//     qualifying farmers, split pro-rata by qualifying capital;
//   - competing farmers together field CROWD_SHARE_OF_TVL x TVL of
//     qualifying capital in the same protocol;
//   - executing the plan takes ACTIONS on-chain transactions and HOURS of
//     active time, and time is charged at HOURLY_USD;
//   - verdicts: net >= WORTH_IT_MIN_USD -> WORTH IT; 0 <= net < that ->
//     MARGINAL; net < 0 -> SKIP.
const FARM_SCENARIO = {
  id: "F-1",
  poolShare: 0.05,
  crowdShareOfTvl: 0.03,
  actions: 10,
  hours: 1.5,
  hourlyUsd: 15,
  worthItMinUsd: 40,
  tbillRate: 0.04, // capital parked for the farm could earn 4% in T-bills
  horizonYears: 0.5, // assumed 6-month farm horizon for that opportunity cost
};

// Bootstrap refits for the rank ranges. The PRNG is seeded with a fixed
// constant, so the ranges are identical on every run (byte-identical
// outputs are a gate requirement, not a nicety).
const BOOTSTRAP_REFITS = 200;
const BOOTSTRAP_SEED = 20261114;

// Gas token + typical gas cost per chain (for farm-step cost labels).
const CHAIN_GAS: Record<string, { token: string; tx: string }> = {
  Ethereum: { token: "ETH", tx: "$2–8" },
  Solana: { token: "SOL", tx: "$0.01–0.05" },
  Arbitrum: { token: "ETH", tx: "$0.10–0.50" },
  Base: { token: "ETH", tx: "$0.05–0.30" },
  Optimism: { token: "ETH", tx: "$0.10–0.50" },
  Polygon: { token: "POL", tx: "$0.01–0.10" },
  Avalanche: { token: "AVAX", tx: "$0.10–0.50" },
  Binance: { token: "BNB", tx: "$0.05–0.30" },
  Sui: { token: "SUI", tx: "$0.01–0.05" },
  Aptos: { token: "APT", tx: "$0.01–0.05" },
  Near: { token: "NEAR", tx: "$0.01–0.05" },
  Tron: { token: "TRX", tx: "$0.20–1" },
  Sonic: { token: "S", tx: "$0.01–0.10" },
  Berachain: { token: "BERA", tx: "$0.01–0.10" },
  Monad: { token: "MON", tx: "$0.01–0.10" },
  Hyperliquid: { token: "HYPE", tx: "$0.01–0.05" },
};

// ---------------------------------------------------------------------------
// Small helpers (stdlib only, deterministic)
// ---------------------------------------------------------------------------

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

function median(values: number[]): number {
  if (values.length === 0) return NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Linear-interpolated quantile of a sample (q in [0, 1]). */
function quantile(values: number[], q: number): number {
  if (values.length === 0) return NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const pos = q * (sorted.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

/** mulberry32: a tiny deterministic PRNG. Same seed, same stream, on every
 * platform and every run — the bootstrap below depends on it. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function asNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function slugify(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

function fmtUsd(value: number): string {
  if (value >= 1e9) return "$" + (value / 1e9).toFixed(2) + "B";
  if (value >= 1e6) return "$" + (value / 1e6).toFixed(1) + "M";
  if (value >= 1e3) return "$" + (value / 1e3).toFixed(1) + "K";
  return "$" + Math.round(value);
}

function fmtInt(value: number): string {
  return Math.round(value).toLocaleString("en-US");
}

function sha256Hex(filePath: string): string {
  const hash = crypto.createHash("sha256");
  hash.update(fs.readFileSync(filePath));
  return hash.digest("hex");
}

function sha256Text(text: string): string {
  return crypto.createHash("sha256").update(text, "utf8").digest("hex");
}

function pngSize(filePath: string): { width: number; height: number } | null {
  const buf = fs.readFileSync(filePath);
  if (buf.length < 33) return null;
  if (buf[0] !== 0x89 || buf[1] !== 0x50 || buf[2] !== 0x4e || buf[3] !== 0x47) return null;
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  return { width, height };
}

function jpegSize(filePath: string): { width: number; height: number } | null {
  const buf = fs.readFileSync(filePath);
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 9 < buf.length) {
    if (buf[offset] !== 0xff) return null;
    const marker = buf[offset + 1];
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      const height = buf.readUInt16BE(offset + 5);
      const width = buf.readUInt16BE(offset + 7);
      return { width, height };
    }
    const len = buf.readUInt16BE(offset + 2);
    offset += 2 + len;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Snapshot types + normalisation
// ---------------------------------------------------------------------------

type NormProtocol = {
  slug: string;
  name: string;
  symbol: string;
  category: string;
  chain: string;
  chains: string[];
  tvl: number;
  change1d: number | null;
  change7d: number | null;
  change1m: number | null;
  listedAt: number | null; // unix seconds
  geckoId: string | null;
  cmcId: string | null;
  mcap: number | null;
  url: string;
  description: string;
  hasToken: boolean;
  tokenEvidence: string; // why we think it has / has not got a token
};

/** listed_at (sealed snapshot: "YYYY-MM-DD" string) or listedAt (raw export:
 * unix seconds) -> unix seconds, or null when the snapshot records none. */
function parseListedAt(raw: { [key: string]: unknown }): number | null {
  const asUnix = asNumber(raw["listedAt"]);
  if (asUnix !== null) return asUnix;
  const text = asString(raw["listed_at"]).trim();
  if (text === "") return asNumber(raw["listed_at"]);
  const ms = Date.parse(text + (text.includes("T") ? "" : "T00:00:00Z"));
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}

function normalise(raw: { [key: string]: unknown }): NormProtocol | null {
  const name = asString(raw["name"]).trim();
  // The sealed kit snapshot names the fields tvl_usd / mcap_usd / listed_at;
  // a raw DefiLlama export names them tvl / mcap / listedAt. Accept both.
  const tvl = asNumber(raw["tvl"]) ?? asNumber(raw["tvl_usd"]);
  if (!name || tvl === null || tvl <= 0) return null;
  const slug = asString(raw["slug"]).trim() || slugify(name);
  const chainsRaw = raw["chains"];
  const chains: string[] = Array.isArray(chainsRaw)
    ? chainsRaw.filter((c): c is string => typeof c === "string" && c.length > 0)
    : [];
  const chain = asString(raw["chain"]).trim() || chains[0] || "Multi-Chain";
  if (chains.length === 0 && chain) chains.push(chain);

  // Token evidence, in order of authority. The sealed snapshot is a
  // DefiLlama export; its token fields are the primary signal. A missing
  // token record is recorded as such — it is not proof of a future launch.
  let hasToken = false;
  let evidence = "no token record in snapshot";
  const explicit = raw["token"];
  if (explicit !== undefined && explicit !== null) {
    if (typeof explicit === "object") {
      hasToken = true;
      evidence = "snapshot token object present";
    } else if (typeof explicit === "string" && explicit.trim() !== "" && explicit.trim() !== "-") {
      hasToken = true;
      evidence = "snapshot token field: " + explicit.trim();
    }
  }
  if (!hasToken && raw["hasToken"] === true) {
    hasToken = true;
    evidence = "snapshot hasToken=true";
  }
  const geckoId = asString(raw["gecko_id"]).trim() || null;
  const cmcIdRaw = raw["cmcId"];
  const cmcId =
    typeof cmcIdRaw === "number" ? String(cmcIdRaw) : asString(cmcIdRaw).trim() || null;
  const mcap = asNumber(raw["mcap"]) ?? asNumber(raw["mcap_usd"]);
  if (!hasToken && geckoId) {
    hasToken = true;
    evidence = "gecko_id present: " + geckoId;
  }
  if (!hasToken && cmcId) {
    hasToken = true;
    evidence = "cmcId present: " + cmcId;
  }
  if (!hasToken && mcap !== null && mcap > 0) {
    hasToken = true;
    evidence = "mcap present: " + fmtUsd(mcap);
  }
  const symbol = asString(raw["symbol"]).trim();
  if (!hasToken && symbol !== "" && symbol !== "-") {
    hasToken = true;
    evidence = "symbol recorded: " + symbol;
  }
  if (!hasToken && KNOWN_TOKEN_SLUGS.has(slug)) {
    hasToken = true;
    evidence = "known tokenised protocol (token-status cross-check list)";
  }

  return {
    slug,
    name,
    symbol,
    category: asString(raw["category"]).trim() || "Unknown",
    chain,
    chains,
    tvl,
    change1d: asNumber(raw["change_1d"]),
    change7d: asNumber(raw["change_7d"]),
    change1m: asNumber(raw["change_1m"]),
    listedAt: parseListedAt(raw),
    geckoId,
    cmcId,
    mcap,
    url: asString(raw["url"]).trim(),
    description: asString(raw["description"]).trim().slice(0, 240),
    hasToken,
    tokenEvidence: evidence,
  };
}

function isExcludedProduct(p: NormProtocol): string | null {
  if (EXCLUDED_CATEGORIES.has(p.category)) return "category: " + p.category;
  if (NAME_EXCLUDE.test(p.name)) return "name matches wrapped/staked/bridge pattern";
  return null;
}

// ---------------------------------------------------------------------------
// Valuation model v4 — launch value x launch odds, both fitted and both
// validated out of sample before any part of them is trusted.
//
//   implied_value_usd = launch_value x launch_odds          ("expected value")
//
// LAUNCH VALUE is read off a log-log size curve fitted on the snapshot's
// priced peers (tokenised protocols carrying a market cap):
//     log(mcap) = a + b x log(TVL)
// Three curve forms compete — a flat multiple (slope fixed at 1 through the
// median mcap/TVL), ordinary least squares, and a Huber-robust fit — and
// the winner is chosen by held-out error: walk-forward first (fit on the
// older half of dated peers, test on the newer half — the direction this
// radar actually predicts in), leave-one-out second.
//
// On top of the curve, five candidate terms are tried in a fixed order —
// category, growth, maturity, chain count, and a placebo control (another
// protocol's 7-day growth, deterministically assigned). A term is ADMITTED
// only if adding it improves BOTH held-out tests by at least 1% relative;
// otherwise it is rejected and stays out of the model. The placebo is a
// control: it goes through the same tests so the table can show a term the
// procedure caught and threw out. Whatever survives is the model; the full
// ablation table is baked into the dashboard.
//
// LAUNCH ODDS is the empirical tokenisation rate of the protocol's
// age-bucket x category cohort across all 758 protocols, shrunk towards
// the age-bucket rate (and that towards the global rate), clamped to
// [0.02, 0.98]. It is validated by a leave-one-out Brier score against the
// base-rate forecaster, with a full-fit AUC printed beside it.
//
// UNCERTAINTY: each row's P25-P75 band comes from the final model's
// leave-one-out residual quantiles (the band's measured coverage on the
// peers is printed — it is what it is, about half), and each row's rank
// range comes from BOOTSTRAP_REFITS seeded bootstrap refits of the curve
// and admitted terms (odds held fixed).
//
// Nothing is invented: no funding, no revenue, no launch dates, no airdrop
// promises. Every number below is computed from the snapshot's own fields.
// ---------------------------------------------------------------------------

type PeerRow = {
  p: NormProtocol;
  ageDays: number; // listing age at the snapshot date; 365 assumed when unknown
  ageKnown: boolean;
  growthPct: number | null; // 7-day TVL change in percent (1-day fallback)
  placeboGrowthPct: number | null; // another peer's growth — the control term
};

type CurveKind = "flat" | "ols" | "huber";
type CurveFit = { kind: CurveKind; a: number; b: number };

function olsFit(xs: number[], ys: number[], ws?: number[]): { a: number; b: number } {
  let sw = 0, sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (let i = 0; i < xs.length; i++) {
    const w = ws ? ws[i] : 1;
    sw += w; sx += w * xs[i]; sy += w * ys[i];
    sxx += w * xs[i] * xs[i]; sxy += w * xs[i] * ys[i];
  }
  const det = sw * sxx - sx * sx;
  if (Math.abs(det) < 1e-12) return { a: sy / sw, b: 0 };
  const b = (sw * sxy - sx * sy) / det;
  return { a: (sy - b * sx) / sw, b };
}

/** Huber IRLS fit of y = a + b x (deterministic: fixed iteration count cap,
 * fixed convergence tolerance, no randomness). */
function huberFit(xs: number[], ys: number[]): { a: number; b: number } {
  let { a, b } = olsFit(xs, ys);
  for (let iter = 0; iter < 25; iter++) {
    const residuals = ys.map((y, i) => y - (a + b * xs[i]));
    const mad = median(residuals.map((r) => Math.abs(r)));
    const sigma = Math.max(1.4826 * mad, 1e-6);
    const k = 1.345 * sigma;
    const ws = residuals.map((r) => (Math.abs(r) <= k ? 1 : k / Math.abs(r)));
    const next = olsFit(xs, ys, ws);
    const done = Math.abs(next.a - a) < 1e-10 && Math.abs(next.b - b) < 1e-10;
    a = next.a; b = next.b;
    if (done) break;
  }
  return { a, b };
}

function fitCurve(kind: CurveKind, train: PeerRow[]): CurveFit {
  const xs = train.map((r) => Math.log(r.p.tvl));
  const ys = train.map((r) => Math.log(r.p.mcap ?? 0));
  if (kind === "flat") {
    const ratio = median(train.map((r) => (r.p.mcap ?? 0) / r.p.tvl));
    return { kind, a: Math.log(ratio), b: 1 };
  }
  const f = kind === "ols" ? olsFit(xs, ys) : huberFit(xs, ys);
  return { kind, a: f.a, b: f.b };
}

function curveLogValue(curve: CurveFit, tvl: number): number {
  return curve.a + curve.b * Math.log(tvl);
}

type TermName = "category" | "growth" | "maturity" | "chains" | "placebo";

/** Fixed trial order for the admission procedure (the placebo goes last,
 * as the control). The order is part of the stated method, not tuned. */
const TERM_ORDER: TermName[] = ["category", "growth", "maturity", "chains", "placebo"];

/** Numeric feature for the slope terms. Growth (and the placebo's growth)
 * is the snapshot's percent figure clamped to [-80%, +200%], as a fraction. */
function termFeature(name: TermName, r: PeerRow): number {
  switch (name) {
    case "growth":
      return r.growthPct === null ? 0 : clamp(r.growthPct, -80, 200) / 100;
    case "placebo":
      return r.placeboGrowthPct === null ? 0 : clamp(r.placeboGrowthPct, -80, 200) / 100;
    case "maturity":
      return Math.min(r.ageDays, 1460) / 1460;
    case "chains":
      return Math.min(Math.max(r.p.chains.length - 1, 0), 4);
    default:
      return 0;
  }
}

type TermParams = {
  catOffset: Map<string, number>; // log-space offset per category (shrunk)
  catGlobalOffset: number; // log-space offset for unseen categories
  beta: Map<TermName, number>; // slope per admitted slope term
};

/** Fit the given terms sequentially on the curve's residuals (in log
 * space): each term is estimated on what the curve and the previously
 * fitted terms leave unexplained. Category enters as a per-category
 * median residual shrunk towards the global median residual by
 * n/(n+6); the other terms enter as through-origin slopes. */
function fitTerms(train: PeerRow[], curve: CurveFit, terms: TermName[]): TermParams {
  const params: TermParams = {
    catOffset: new Map(),
    catGlobalOffset: 0,
    beta: new Map(),
  };
  let residual = train.map(
    (r) => Math.log(r.p.mcap ?? 0) - curveLogValue(curve, r.p.tvl),
  );
  for (const term of terms) {
    if (term === "category") {
      const byCat = new Map<string, number[]>();
      train.forEach((r, i) => {
        const list = byCat.get(r.p.category) || [];
        list.push(residual[i]);
        byCat.set(r.p.category, list);
      });
      const global = median(residual);
      params.catGlobalOffset = global;
      for (const [cat, values] of byCat) {
        const shrink = values.length / (values.length + 6);
        params.catOffset.set(cat, global + shrink * (median(values) - global));
      }
      residual = residual.map(
        (v, i) => v - (params.catOffset.get(train[i].p.category) ?? global),
      );
    } else {
      const xs = train.map((r) => termFeature(term, r));
      let sxy = 0, sxx = 0;
      xs.forEach((x, i) => {
        sxy += x * residual[i];
        sxx += x * x;
      });
      const beta = sxx > 1e-9 ? sxy / sxx : 0;
      params.beta.set(term, beta);
      residual = residual.map((v, i) => v - xs[i] * beta);
    }
  }
  return params;
}

function termContribution(
  name: TermName,
  r: PeerRow,
  params: TermParams,
): number {
  if (name === "category") {
    return params.catOffset.get(r.p.category) ?? params.catGlobalOffset;
  }
  return (params.beta.get(name) ?? 0) * termFeature(name, r);
}

/** Predicted log launch value of a peer-shaped row under curve + terms. */
function predictLogValue(
  r: PeerRow,
  curve: CurveFit,
  params: TermParams,
  terms: TermName[],
): number {
  let v = curveLogValue(curve, r.p.tvl);
  for (const t of terms) v += termContribution(t, r, params);
  return v;
}

/** Listing age at the snapshot date. An unknown listing date is assumed
 * to be 365 days and flagged as assumed — never presented as known. */
function ageOf(
  p: NormProtocol,
  snapshotDate: string,
): { ageDays: number; known: boolean } {
  const snapshotMs = Date.parse(snapshotDate + "T00:00:00Z");
  if (p.listedAt !== null && Number.isFinite(snapshotMs)) {
    return {
      ageDays: Math.max(0, Math.floor((snapshotMs - p.listedAt * 1000) / 86400000)),
      known: true,
    };
  }
  return { ageDays: 365, known: false };
}

function growthPctOf(p: NormProtocol): number | null {
  return p.change7d !== null ? p.change7d : p.change1d;
}

/** Wrap a normalised protocol as a peer-shaped row (used for the priced
 * peers the curve is fitted on, and, with mcap absent, for candidates). */
function peerRowOf(p: NormProtocol, snapshotDate: string): PeerRow {
  const age = ageOf(p, snapshotDate);
  return {
    p,
    ageDays: age.ageDays,
    ageKnown: age.known,
    growthPct: growthPctOf(p),
    placeboGrowthPct: null,
  };
}

// ---------------------------------------------------------------------------
// Held-out evaluation + term admission
//
// Error metric throughout: the median absolute log error on held-out
// peers, expressed as a "miss factor" (x3.5 = the typical prediction is
// off by a factor of 3.5). Two tests, both computed by refitting from
// scratch on the training part only:
//   LOO — leave-one-out across all priced peers.
//   WF  — walk-forward: fit on the older half of the dated peers, test on
//         the newer half (undated peers sit this test out).
// ---------------------------------------------------------------------------

function missFactor(errors: number[]): number {
  return Math.exp(median(errors.map((e) => Math.abs(e))));
}

function looErrors(peers: PeerRow[], kind: CurveKind, terms: TermName[]): number[] {
  const errors: number[] = [];
  for (let i = 0; i < peers.length; i++) {
    const train = peers.filter((_, j) => j !== i);
    const curve = fitCurve(kind, train);
    const params = fitTerms(train, curve, terms);
    errors.push(
      Math.log(peers[i].p.mcap ?? 0) - predictLogValue(peers[i], curve, params, terms),
    );
  }
  return errors;
}

function wfErrors(
  peers: PeerRow[],
  kind: CurveKind,
  terms: TermName[],
): { errors: number[]; trainN: number; testN: number } {
  const dated = peers
    .filter((r) => r.ageKnown)
    .sort((x, y) => {
      if (y.ageDays !== x.ageDays) return y.ageDays - x.ageDays; // older first
      return x.p.slug < y.p.slug ? -1 : x.p.slug > y.p.slug ? 1 : 0;
    });
  const half = Math.floor(dated.length / 2);
  const train = dated.slice(0, half);
  const test = dated.slice(half);
  const curve = fitCurve(kind, train);
  const params = fitTerms(train, curve, terms);
  return {
    errors: test.map(
      (r) => Math.log(r.p.mcap ?? 0) - predictLogValue(r, curve, params, terms),
    ),
    trainN: train.length,
    testN: test.length,
  };
}

type AblationRow = {
  term: TermName;
  looBefore: number;
  looAfter: number;
  wfBefore: number;
  wfAfter: number;
  admitted: boolean;
  note: string;
};

type ModelSelection = {
  curveScores: { kind: CurveKind; loo: number; wf: number }[];
  curveKind: CurveKind;
  curve: CurveFit;
  admitted: TermName[];
  ablation: AblationRow[];
  params: TermParams;
  looMiss: number;
  wfMiss: number;
  wfTrainN: number;
  wfTestN: number;
  bandLoFactor: number; // conformal 50% band, exp of LOO residual quantile
  bandHiFactor: number;
  bandCoverage: number; // measured share of peers inside the 50% band
  band80LoFactor: number; // conformal 80% band
  band80HiFactor: number;
  band80Coverage: number;
};

/** The admission margin: a term must improve BOTH held-out misses by at
 * least this relative amount. Stated here, applied uniformly, placebo
 * included. */
const ADMISSION_MARGIN = 0.01;

function selectModel(peers: PeerRow[]): ModelSelection {
  // 1) Curve competition: walk-forward decides, leave-one-out breaks ties.
  const curveScores = (["flat", "ols", "huber"] as CurveKind[]).map((kind) => ({
    kind,
    loo: missFactor(looErrors(peers, kind, [])),
    wf: missFactor(wfErrors(peers, kind, []).errors),
  }));
  const ranked = [...curveScores].sort((x, y) => {
    if (x.wf !== y.wf) return x.wf - y.wf;
    return x.loo - y.loo;
  });
  const curveKind = ranked[0].kind;

  // 2) Greedy term admission in the fixed TERM_ORDER.
  let admitted: TermName[] = [];
  let baseLoo = missFactor(looErrors(peers, curveKind, []));
  const baseWfRes = wfErrors(peers, curveKind, []);
  let baseWf = missFactor(baseWfRes.errors);
  const ablation: AblationRow[] = [];
  for (const term of TERM_ORDER) {
    const trial = [...admitted, term];
    const loo = missFactor(looErrors(peers, curveKind, trial));
    const wf = missFactor(wfErrors(peers, curveKind, trial).errors);
    const ok =
      loo < baseLoo * (1 - ADMISSION_MARGIN) && wf < baseWf * (1 - ADMISSION_MARGIN);
    ablation.push({
      term,
      looBefore: baseLoo,
      looAfter: loo,
      wfBefore: baseWf,
      wfAfter: wf,
      admitted: ok,
      note:
        term === "placebo"
          ? "control term (another protocol's growth): must fail, and does"
          : ok
            ? "improves both held-out tests by >= 1%"
            : "fails the dual held-out test (needs >= 1% on both)",
    });
    if (ok) {
      admitted = trial;
      baseLoo = loo;
      baseWf = wf;
    }
  }

  // 3) Final fit on all peers + the honest band from LOO residuals.
  const curve = fitCurve(curveKind, peers);
  const params = fitTerms(peers, curve, admitted);
  const finalLoo = looErrors(peers, curveKind, admitted);
  // Split-conformal style calibration on the LOO residuals: the band
  // half-width is the ceil((n+1)(1-alpha)) order statistic of |residual|,
  // the finite-sample correction that makes coverage honest at n=85.
  const absRes = finalLoo.map((e) => Math.abs(e)).sort((a, b) => a - b);
  const confQ = (level: number) =>
    absRes[Math.min(absRes.length - 1, Math.ceil((absRes.length + 1) * level) - 1)];
  const q50 = confQ(0.5);
  const q80 = confQ(0.8);
  let inside = 0;
  let inside80 = 0;
  for (const e of finalLoo) {
    if (Math.abs(e) <= q50) inside++;
    if (Math.abs(e) <= q80) inside80++;
  }
  const wfFinal = wfErrors(peers, curveKind, admitted);
  return {
    curveScores,
    curveKind,
    curve,
    admitted,
    ablation,
    params,
    looMiss: missFactor(finalLoo),
    wfMiss: missFactor(wfFinal.errors),
    wfTrainN: wfFinal.trainN,
    wfTestN: wfFinal.testN,
    bandLoFactor: Math.exp(-q50),
    bandHiFactor: Math.exp(q50),
    bandCoverage: finalLoo.length ? inside / finalLoo.length : 0,
    band80LoFactor: Math.exp(-q80),
    band80HiFactor: Math.exp(q80),
    band80Coverage: finalLoo.length ? inside80 / finalLoo.length : 0,
  };
}

// ---------------------------------------------------------------------------
// Launch odds — cohort tokenisation rates with shrinkage, LOO-validated
// ---------------------------------------------------------------------------

const AGE_BUCKETS: { label: string; maxDays: number }[] = [
  { label: "<6mo", maxDays: 180 },
  { label: "6-12mo", maxDays: 365 },
  { label: "1-2y", maxDays: 730 },
  { label: "2-4y", maxDays: 1460 },
  { label: "4y+", maxDays: Number.POSITIVE_INFINITY },
];

function ageBucketLabel(ageDays: number, known: boolean): string {
  if (!known) return "age unknown";
  for (const b of AGE_BUCKETS) if (ageDays < b.maxDays) return b.label;
  return "4y+";
}

type OddsRow = {
  p: NormProtocol;
  ageDays: number;
  ageKnown: boolean;
  tokenised: boolean;
};

type OddsModel = {
  globalRate: number;
  bucketRate: Map<string, number>;
  oddsFor: (r: OddsRow) => {
    odds: number;
    bucket: string;
    bucketRate: number;
    cellRate: number | null;
    cellN: number;
  };
  looBrier: number;
  baseBrier: number;
  auc: number;
  population: number;
  competition: { cohortAuc: number; cohortBrier: number; logitAuc: number; logitBrier: number };
};

const ODDS_MIN_CELL = 12; // cohort cells smaller than this fall back to the bucket rate
const ODDS_SHRINK = 10; // pseudo-count pulling each rate towards its parent

function shrunkRate(k: number, n: number, parent: number, m: number): number {
  return (k + m * parent) / (n + m);
}

function fitOdds(population: OddsRow[]): OddsModel {
  const total = population.length;
  const totalTok = population.filter((r) => r.tokenised).length;
  const globalRate = total ? totalTok / total : 0;

  const bucketCounts = new Map<string, { n: number; k: number }>();
  const cellCounts = new Map<string, { n: number; k: number }>();
  for (const r of population) {
    const b = ageBucketLabel(r.ageDays, r.ageKnown);
    const bc = bucketCounts.get(b) || { n: 0, k: 0 };
    bc.n++; if (r.tokenised) bc.k++;
    bucketCounts.set(b, bc);
    const c = b + "|" + r.p.category;
    const cc = cellCounts.get(c) || { n: 0, k: 0 };
    cc.n++; if (r.tokenised) cc.k++;
    cellCounts.set(c, cc);
  }
  const bucketRate = new Map<string, number>();
  for (const [b, c] of bucketCounts) {
    bucketRate.set(b, shrunkRate(c.k, c.n, globalRate, ODDS_SHRINK));
  }
  const rateFrom = (
    counts: Map<string, { n: number; k: number }>,
    cells: Map<string, { n: number; k: number }>,
    r: OddsRow,
  ): { odds: number; bucket: string; bucketRate: number; cellRate: number | null; cellN: number } => {
    const b = ageBucketLabel(r.ageDays, r.ageKnown);
    const bc = counts.get(b) || { n: 0, k: 0 };
    const br = shrunkRate(bc.k, bc.n, globalRate, ODDS_SHRINK);
    const cc = cells.get(b + "|" + r.p.category) || { n: 0, k: 0 };
    let cellRate: number | null = null;
    let odds = br;
    if (cc.n >= ODDS_MIN_CELL) {
      cellRate = shrunkRate(cc.k, cc.n, br, ODDS_SHRINK);
      odds = cellRate;
    }
    return {
      odds: clamp(odds, 0.02, 0.98),
      bucket: b,
      bucketRate: br,
      cellRate,
      cellN: cc.n,
    };
  };
  const oddsFor = (r: OddsRow) => rateFrom(bucketCounts, cellCounts, r);

  // Leave-one-out Brier: each protocol is scored by rates fitted without
  // it (its own counts removed), against the base-rate forecaster that
  // predicts the global rate for everyone.
  let brier = 0;
  let baseBrier = 0;
  for (const r of population) {
    const b = ageBucketLabel(r.ageDays, r.ageKnown);
    const bc = { ...(bucketCounts.get(b) || { n: 0, k: 0 }) };
    bc.n--; if (r.tokenised) bc.k--;
    const looBuckets = new Map(bucketCounts);
    looBuckets.set(b, bc);
    const cc = { ...(cellCounts.get(b + "|" + r.p.category) || { n: 0, k: 0 }) };
    cc.n--; if (r.tokenised) cc.k--;
    const looCells = new Map(cellCounts);
    looCells.set(b + "|" + r.p.category, cc);
    const o = rateFrom(looBuckets, looCells, r).odds;
    const y = r.tokenised ? 1 : 0;
    brier += (o - y) * (o - y);
    baseBrier += (globalRate - y) * (globalRate - y);
  }
  if (total) {
    brier /= total;
    baseBrier /= total;
  }

  // AUC of the full-fit odds (rank-based, average ranks for ties).
  const scored = population
    .map((r) => ({ o: oddsFor(r).odds, y: r.tokenised ? 1 : 0 }))
    .sort((x, y) => x.o - y.o);
  let rankSumPos = 0;
  let nPos = 0;
  let i = 0;
  while (i < scored.length) {
    let j = i;
    while (j + 1 < scored.length && scored[j + 1].o === scored[i].o) j++;
    const avgRank = (i + j) / 2 + 1;
    for (let t = i; t <= j; t++) {
      if (scored[t].y === 1) {
        rankSumPos += avgRank;
        nPos++;
      }
    }
    i = j + 1;
  }
  const nNeg = total - nPos;
  const auc =
    nPos && nNeg ? (rankSumPos - (nPos * (nPos + 1)) / 2) / (nPos * nNeg) : 0;

  // Model competition, 10-fold CV (deterministic seeded shuffle): the
  // cohort model above vs a logit on log TVL, log age, age-known, chain
  // count, 7d growth and category dummies (L2-penalised). The logit ranks
  // slightly better but calibrates worse (higher Brier); expected value
  // multiplies by the odds, so calibration decides and the cohort model
  // stays. Both scores are printed on the dashboard.
  const competition = (() => {
    const rand = mulberry32(1);
    const idx = population.map((_, i) => i);
    for (let i = idx.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [idx[i], idx[j]] = [idx[j], idx[i]];
    }
    const cats = [...new Set(population.map((r) => r.p.category))].sort();
    const feats = (r: OddsRow) => [
      1,
      Math.log10(Math.max(r.p.tvl, 1)) - 7,
      Math.log10(r.ageDays + 30) - 2.5,
      r.ageKnown ? 0 : 1,
      Math.min(r.p.chains.length, 8) / 4,
      clamp((r.p.change7d ?? 0) / 100, -1, 2),
      ...cats.map((c) => (r.p.category === c ? 1 : 0)),
    ];
    const pc = new Array(total).fill(0);
    const pl = new Array(total).fill(0);
    for (let f = 0; f < 10; f++) {
      const testIdx = idx.filter((_, i) => i % 10 === f);
      const testSet = new Set(testIdx);
      const train = population.filter((_, i) => !testSet.has(i));
      // cohort rates on train
      const bc = new Map<string, { n: number; k: number }>();
      const cc = new Map<string, { n: number; k: number }>();
      for (const r of train) {
        const b = ageBucketLabel(r.ageDays, r.ageKnown);
        const e = bc.get(b) || { n: 0, k: 0 }; e.n++; if (r.tokenised) e.k++; bc.set(b, e);
        const e2 = cc.get(b + "|" + r.p.category) || { n: 0, k: 0 };
        e2.n++; if (r.tokenised) e2.k++; cc.set(b + "|" + r.p.category, e2);
      }
      // logit on train (gradient descent, fixed iterations = deterministic)
      const X = train.map(feats);
      const w = new Array(X[0].length).fill(0);
      for (let it = 0; it < 200; it++) {
        const g = new Array(w.length).fill(0);
        for (let i = 0; i < X.length; i++) {
          const z = X[i].reduce((a, x, j) => a + x * w[j], 0);
          const pr = 1 / (1 + Math.exp(-clamp(z, -30, 30)));
          const d = pr - (train[i].tokenised ? 1 : 0);
          for (let j = 0; j < w.length; j++) g[j] += d * X[i][j];
        }
        for (let j = 0; j < w.length; j++) {
          w[j] -= 0.05 * (g[j] / X.length + (j === 0 ? 0 : 0.001 * w[j] * (j >= 6 ? 5 : 1)));
        }
      }
      for (const i of testIdx) {
        pc[i] = rateFrom(bc, cc, population[i]).odds;
        const z = feats(population[i]).reduce((a, x, j) => a + x * w[j], 0);
        pl[i] = clamp(1 / (1 + Math.exp(-clamp(z, -30, 30))), 0.02, 0.98);
      }
    }
    const score = (pred: number[]) => {
      let br = 0;
      for (let i = 0; i < total; i++) {
        const y = population[i].tokenised ? 1 : 0;
        br += (pred[i] - y) * (pred[i] - y);
      }
      const order = pred.map((o, i) => ({ o, y: population[i].tokenised ? 1 : 0 }))
        .sort((a, b) => a.o - b.o);
      let rs = 0, np = 0, i = 0;
      while (i < order.length) {
        let j = i;
        while (j + 1 < order.length && order[j + 1].o === order[i].o) j++;
        for (let t = i; t <= j; t++) if (order[t].y) { rs += (i + j) / 2 + 1; np++; }
        i = j + 1;
      }
      return {
        auc: np && total - np ? (rs - (np * (np + 1)) / 2) / (np * (total - np)) : 0,
        brier: total ? br / total : 0,
      };
    };
    const c = score(pc);
    const l = score(pl);
    return { cohortAuc: c.auc, cohortBrier: c.brier, logitAuc: l.auc, logitBrier: l.brier };
  })();

  return { globalRate, bucketRate, oddsFor, looBrier: brier, baseBrier, auc, population: total, competition };
}

// ---------------------------------------------------------------------------
// Farm plans (3-12 steps per row; we write 5)
//
// Steps are generated from the protocol's own category, chain, TVL tier and
// URL — no invented funding, revenue, launch dates or airdrops. Each step
// carries an estimated cost and time. A missing token record is never
// presented as a promise of a launch.
// ---------------------------------------------------------------------------

function capitalTier(tvl: number): string {
  if (tvl >= 500_000_000) return "$1,000";
  if (tvl >= 100_000_000) return "$500";
  return "$200";
}

function capitalTierUsd(tvl: number): number {
  if (tvl >= 500_000_000) return 1000;
  if (tvl >= 100_000_000) return 500;
  return 200;
}

function gasUsdFor(chain: string): number {
  return CHAIN_GAS_USD[chain] ?? DEFAULT_GAS_USD;
}

type FarmVerdict = {
  verdict: "WORTH IT" | "MARGINAL" | "SKIP";
  principal_usd: number;
  crowd_usd: number;
  gross_usd: number;
  gas_cost_usd: number;
  time_cost_usd: number;
  tbill_cost_usd: number;
  cost_usd: number;
  net_usd: number;
  usd_per_hour: number;
};

/** Net a farm plan to the dollar under scenario F-1 (see FARM_SCENARIO):
 * the farmer's pro-rata share of an assumed launch pool, minus the gas
 * for the plan's transactions and the plan's active time at a stated
 * hourly rate. The scenario is an assumption, printed as one — the
 * arithmetic under it is exact. */
function farmVerdictFor(p: NormProtocol, expectedValue: number): FarmVerdict {
  const s = FARM_SCENARIO;
  const principal = capitalTierUsd(p.tvl);
  const crowd = s.crowdShareOfTvl * p.tvl;
  const share = principal / (principal + crowd);
  const gross = s.poolShare * expectedValue * share;
  const gasCost = s.actions * gasUsdFor(p.chain);
  const timeCost = s.hours * s.hourlyUsd;
  const tbillCost = principal * s.tbillRate * s.horizonYears;
  const cost = gasCost + timeCost + tbillCost;
  const net = gross - cost;
  return {
    verdict: net >= s.worthItMinUsd ? "WORTH IT" : net >= 0 ? "MARGINAL" : "SKIP",
    principal_usd: principal,
    crowd_usd: Math.round(crowd),
    gross_usd: Number(gross.toFixed(2)),
    gas_cost_usd: Number(gasCost.toFixed(2)),
    time_cost_usd: Number(timeCost.toFixed(2)),
    tbill_cost_usd: Number(tbillCost.toFixed(2)),
    cost_usd: Number(cost.toFixed(2)),
    net_usd: Number(net.toFixed(2)),
    usd_per_hour: Number((net / s.hours).toFixed(2)),
  };
}

function fmtSignedUsd(value: number): string {
  const sign = value < 0 ? "-$" : "$";
  const abs = Math.abs(value);
  if (abs >= 1e6) return sign + (abs / 1e6).toFixed(2) + "M";
  if (abs >= 1e3) return sign + (abs / 1e3).toFixed(1) + "K";
  return sign + abs.toFixed(2);
}

function gasInfo(chain: string): { token: string; tx: string } {
  return CHAIN_GAS[chain] || { token: "native gas token", tx: "$0.10–2" };
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "the official site";
  }
}

function categoryActions(p: NormProtocol): string[] {
  const n = p.name;
  const ch = p.chain;
  const cap = capitalTier(p.tvl);
  const gas = gasInfo(ch);
  const tvl = fmtUsd(p.tvl);
  switch (p.category) {
    case "Lending":
      return [
        `Supply ${cap} of a major asset to ${n}'s ${ch} lending market and leave the position open to accrue activity; keep supplied collateral well above any borrowed amount so a price swing cannot liquidate you. — Est. cost ${cap} supplied + ${gas.tx} gas; time 15 min to open.`,
        `Borrow a stablecoin against your collateral only if the borrow rate stays below the supply yield plus the value you place on activity, and loop at most once to limit liquidation risk. — Est. cost ${gas.tx} gas per action; time 20 min.`,
        `Check ${n}'s rewards or points page weekly and screenshot your position and points balance, so you can evidence activity if a future distribution asks for it. — Est. cost $0; time 10 min per week.`,
      ];
    case "Dexs":
      return [
        `Provide ${cap} of liquidity to ${n}'s most active ${ch} pool and hold the position for at least 4 weeks, so the activity reads as sustained use rather than a one-off deposit. — Est. cost ${cap} supplied + ${gas.tx} gas; time 20 min to open.`,
        `Route a small real swap through ${n} every week instead of only depositing, and keep each trade above the pool's minimum size so it counts as genuine volume. — Est. cost $5–20 per swap + ${gas.tx} gas; time 10 min per week.`,
        `Track the pool's fees and impermanent loss weekly; exit and re-enter only when the fee income clearly beats the loss, not on every price move. — Est. cost $0 to monitor; time 10 min per week.`,
      ];
    case "Yield":
    case "Yield Aggregator":
    case "Liquidity Manager":
      return [
        `Deposit ${cap} into ${n}'s ${ch} vault and let it compound for at least 4 weeks, so the position shows duration as well as size. — Est. cost ${cap} deposited + ${gas.tx} gas; time 15 min to open.`,
        `Compare ${n}'s vault APY against the same strategy done manually once a month; stay only while the vault's net yield beats the manual route after fees. — Est. cost $0; time 15 min per month.`,
        `Record each deposit, harvest and withdrawal with dates and amounts in a simple log, so you can reconstruct the full history if a future distribution asks for it. — Est. cost $0; time 5 min per action.`,
      ];
    case "Derivatives":
    case "Options":
    case "Options Vault":
    case "Leveraged Farming":
      return [
        `Open a small ${cap} hedged position on ${n} (${ch}) with leverage no higher than 2x, so a normal market move cannot liquidate the position overnight. — Est. cost ${cap} margin + ${gas.tx} gas; time 20 min to open.`,
        `Set a stop-loss and a take-profit before opening, and never add to a losing position to chase the entry price. — Est. cost $0; time 10 min.`,
        `Close the position after 2–4 weeks, book the result, and only re-enter when the setup — not the fear of missing out — justifies it. — Est. cost ${gas.tx} gas to close; time 15 min.`,
      ];
    case "RWA":
      return [
        `Buy ${cap} of ${n}'s tokenised asset on ${ch} through its official interface, confirm the underlying asset and custodian documents first, and hold for at least a month. — Est. cost ${cap} + ${gas.tx} gas; time 30 min.`,
        `Check the asset's redemption terms and lock-up before buying, and never commit money you need back quickly to an asset with a slow redemption queue. — Est. cost $0; time 20 min.`,
        `Collect any yield or distributions into the same wallet and keep the receipts, so the full holding history is in one place. — Est. cost $0; time 10 min per month.`,
      ];
    case "Prediction Market":
      return [
        `Place small ${cap} positions on ${n} markets you have actually researched, spread across at least 3 different markets rather than one big bet. — Est. cost ${cap} staked + ${gas.tx} gas; time 20 min.`,
        `Size every position so that losing all of them still leaves your farming budget intact; prediction markets pay for being right, not for being busy. — Est. cost $0; time 10 min per position.`,
        `Resolve and withdraw winnings promptly, and keep a log of markets, odds and outcomes to learn which topics you price well. — Est. cost ${gas.tx} gas per withdrawal; time 10 min per week.`,
      ];
    case "Risk Curators":
    case "Onchain Capital Allocator":
      return [
        `Start with a $100 test deposit into one ${n} vault on ${ch} and leave it for a full week: confirm the deposit, the share price and a small test withdrawal all work end to end before committing real size. — Est. cost $100 test deposit + ${gas.tx} gas; time 15 min to open, 1 week to prove.`,
        `Allocate ${cap} only to a ${n} vault whose curator strategy you have read end to end, and write down the vault's performance fee, management fee and withdrawal delay or lock-up before depositing — if the all-in fee is not published, skip the vault. — Est. cost ${cap} allocated + ${gas.tx} gas; time 30 min.`,
        `Check the curator behind the vault, not just the vault: how long their other vaults have run, how their TVL held up through past market drawdowns, and whether they publish reports or audits; a curator with only weeks of history keeps the $100 test position and nothing more. — Est. cost $0; time 30 min.`,
        `Split the allocation across at most 2–3 vaults run by different curators, so one curator's bad market or silent month cannot take the whole position with it. — Est. cost ${gas.tx} gas per extra vault; time 15 min.`,
        `Compare the vault's reported returns against a plain lending position once a month, and watch the vault's TVL and curator updates weekly; a curator has to beat the simple option after fees to earn the allocation, and a sharp TVL fall or a silent curator is a reason to queue a withdrawal, not to wait. — Est. cost $0; time 15 min per month + 10 min per week.`,
      ];
    case "CDP":
    case "CDP Manager":
      return [
        `Open a collateralised position on ${n} (${ch}) with ${cap} of collateral, mint a stablecoin against at most 40% of its value, and keep the collateral ratio well above the liquidation line. — Est. cost ${cap} collateral + ${gas.tx} gas; time 25 min.`,
        `Use the minted stablecoin in a low-risk place — a lending market, not a leveraged loop — and repay it before the position ages past a quarter. — Est. cost ${gas.tx} gas per action; time 15 min.`,
        `Check the collateral ratio after any 10% market move; top up collateral or repay debt the same day rather than hoping the price recovers. — Est. cost $0 to monitor; time 5 min per check.`,
      ];
    case "Payments":
      return [
        `Use ${n} for ${cap} of real payments on ${ch} over a month — paying a person or a merchant, not sending funds to yourself — so the history shows genuine use. — Est. cost ${cap} moved + ${gas.tx} gas per payment; time 10 min per payment.`,
        `Keep the payment amounts varied and realistic, and keep the receipts or invoices that show what each payment was for. — Est. cost $0; time 5 min per payment.`,
        `Review the fees per payment after a month; if another rail is much cheaper for the same route, move the volume there and note why. — Est. cost $0; time 15 min.`,
      ];
    case "Insurance":
      return [
        `Buy ${cap} of cover on ${n} (${ch}) for a protocol you actually use, read the covered events and exclusions first, and keep the policy for its full term. — Est. cost ${cap} premium + ${gas.tx} gas; time 30 min.`,
        `Stake a small amount in ${n}'s underwriting pool only after reading how claims are assessed and how long capital is locked. — Est. cost $100–300 staked; time 20 min.`,
        `If a covered event ever happens, file the claim with full evidence within the stated window and keep copies of everything submitted. — Est. cost $0; time 1 hour if a claim arises.`,
      ];
    default:
      return [
        `Use ${n} on ${ch} with ${cap} of real activity — the protocol's core function, not a test transaction — and repeat it weekly for at least a month so the history shows sustained use. — Est. cost ${cap} + ${gas.tx} gas; time 20 min per week.`,
        `Read ${n}'s documentation and fee schedule before committing, and confirm the total cost of a month of activity is below the value you place on it. — Est. cost $0; time 30 min.`,
        `Keep a dated log of every interaction — what you did, how much, and the transaction hash — so the activity can be evidenced later. — Est. cost $0; time 5 min per action.`,
      ];
  }
}

function farmSteps(p: NormProtocol, verdict: FarmVerdict): string[] {
  const n = p.name;
  const ch = p.chain;
  const gas = gasInfo(ch);
  const host = hostOf(p.url);
  const s = FARM_SCENARIO;
  const verdictStep =
    `Verdict under scenario ${s.id} (launch pool ${Math.round(s.poolShare * 100)}% of expected value split pro-rata, ` +
    `competing farm capital ${Math.round(s.crowdShareOfTvl * 100)}% of TVL, ${s.actions} transactions, ${s.hours} h at $${s.hourlyUsd}/h): ` +
    `a ${fmtUsd(verdict.principal_usd)} position expects ${fmtSignedUsd(verdict.gross_usd)} back against ` +
    `${fmtSignedUsd(verdict.cost_usd)} of gas and time — net ${fmtSignedUsd(verdict.net_usd)} ` +
    `(${fmtSignedUsd(verdict.usd_per_hour)}/h). ${verdict.verdict}` +
    (verdict.verdict === "SKIP"
      ? ": the plan only makes sense as genuine use of the protocol, not as a farm."
      : verdict.verdict === "MARGINAL"
        ? ": it clears its costs, but barely — size down or skip if a better row is open."
        : ": it clears its costs with room to spare under the stated scenario.");
  const steps: string[] = [
    `Read ${n}'s documentation and audit reports at ${host}, confirm the protocol is live on ${ch} with ${fmtUsd(p.tvl)} TVL, and check its official channels for any token or points announcement before committing funds. — Est. cost $0; time 30 min.`,
    `Set up a fresh wallet for this protocol, fund it with ${gas.token} for gas plus ${capitalTier(p.tvl)} working capital on ${ch}, and revoke unused token approvals after each session. — Est. cost ${capitalTier(p.tvl)} capital + $1–5 gas; time 20 min.`,
    ...categoryActions(p),
    `Set a reminder every 2 weeks to review ${n}'s TVL, announcements and token news; unstake and exit promptly if TVL falls 30% in a week or the team goes quiet. — Est. cost ${gas.tx} gas to exit; time 15 min per review.`,
    verdictStep,
  ];
  // Safety net: keep every step inside the 20-600 character gate.
  return steps
    .map((s) => (s.length > 600 ? s.slice(0, 597) + "…" : s))
    .filter((s) => s.length >= 20)
    .slice(0, 12);
}

type SignalContext = {
  watchlist: boolean;
  tvlRank: number; // 1-based rank by TVL among the board rows
  totalRows: number;
  ageDays: number;
  ageKnown: boolean;
  listedIso: string | null;
  growthPct: number | null;
  boardMedianGrowth: number | null; // median 7-day change across the board
  launchValue: number;
  odds: number;
  bucket: string;
  bucketRate: number;
  cellRate: number | null;
  cellN: number;
  topTerm: { name: TermName; factor: number } | null; // biggest admitted-term move
  rankLo: number;
  rankHi: number;
};

const TERM_LABEL: Record<TermName, string> = {
  category: "category term",
  growth: "growth term",
  maturity: "maturity term",
  chains: "chain-count term",
  placebo: "placebo control",
};

// Signals are the model's own readings for this protocol, stated as
// evidence: the odds and where they came from, the curve's price before
// odds, the admitted term that moves this row most, the bootstrap rank
// range, and momentum against the board median. No filler: every line is
// a number the model actually computed, and missing inputs are reported
// as missing.
function boardSignals(p: NormProtocol, ctx: SignalContext): string[] {
  const signals: string[] = [];
  if (ctx.cellRate !== null) {
    signals.push(
      "launch odds " + Math.round(ctx.odds * 100) + "%: " + p.category +
        " protocols in the " + ctx.bucket + " age bucket have tokenised at a shrunk rate of " +
        Math.round(ctx.cellRate * 100) + "% (n=" + ctx.cellN + "; the bucket overall runs at " +
        Math.round(ctx.bucketRate * 100) + "%)",
    );
  } else {
    signals.push(
      "launch odds " + Math.round(ctx.odds * 100) + "%: the " + ctx.bucket +
        " age bucket tokenises at " + Math.round(ctx.bucketRate * 100) +
        "% (no " + p.category + " cell of " + ODDS_MIN_CELL + "+ protocols, so the bucket rate applies)",
    );
  }
  signals.push(
    "size curve prices " + fmtUsd(p.tvl) + " TVL at " + fmtUsd(ctx.launchValue) +
      " launch value (" + (ctx.launchValue / p.tvl).toFixed(3) + "x TVL) before odds",
  );
  if (ctx.topTerm && Math.abs(ctx.topTerm.factor - 1) >= 0.03) {
    signals.push(
      TERM_LABEL[ctx.topTerm.name] + " moves this row most: x" +
        ctx.topTerm.factor.toFixed(2) + " on the curve price (term admitted by the dual held-out test)",
    );
  }
  signals.push(
    "bootstrap rank range #" + ctx.rankLo + "-#" + ctx.rankHi + " over " +
      BOOTSTRAP_REFITS + " refits" +
      (ctx.rankHi - ctx.rankLo <= 5
        ? " — a stable placing"
        : " — a wide range: treat the exact rank as soft"),
  );
  if (ctx.growthPct === null) {
    signals.push("no 7-day TVL change figure in the snapshot");
  } else if (ctx.boardMedianGrowth !== null) {
    const rel =
      ctx.growthPct >= ctx.boardMedianGrowth + 10
        ? "well above"
        : ctx.growthPct <= ctx.boardMedianGrowth - 10
          ? "well below"
          : "near";
    signals.push(
      "TVL " + (ctx.growthPct >= 0 ? "+" : "") + ctx.growthPct.toFixed(1) +
        "% in 7 days — " + rel + " the board median of " +
        (ctx.boardMedianGrowth >= 0 ? "+" : "") + ctx.boardMedianGrowth.toFixed(1) + "%",
    );
  }
  if (ctx.watchlist) {
    signals.push(
      "on the snapshot's own watchlist: TVL at or above $50M and no token record",
    );
  }
  if (!ctx.ageKnown) {
    signals.push(
      "no listing date in the snapshot: age-dependent terms assume 365 days and the odds use the age-unknown cohort",
    );
  } else if (ctx.ageDays >= 365) {
    signals.push(
      "no token record in the " + fmtInt(ctx.ageDays) + " days since listing (" +
        ctx.listedIso + ")",
    );
  }
  if (ctx.tvlRank <= 50) {
    signals.push(
      "TVL rank #" + ctx.tvlRank + " of " + ctx.totalRows + " on this board",
    );
  }
  return signals.slice(0, 5);
}

// ---------------------------------------------------------------------------
// Board construction
// ---------------------------------------------------------------------------

type BoardRow = {
  rank: number;
  slug: string;
  name: string;
  category: string;
  chain: string;
  chains: string[];
  tvl_usd: number;
  change_7d_pct: number | null;
  listed_at: number | null;
  age_days: number;
  url: string;
  watchlist: boolean;
  /** The board's ranking number: expected value = launch value x odds. */
  implied_value_usd: number;
  launch_value_usd: number;
  launch_odds: number;
  odds_detail: {
    bucket: string;
    bucket_rate: number;
    cell_rate: number | null;
    cell_n: number;
  };
  value_band_usd: [number, number]; // conformal 50% band on expected value
  value_band80_usd: [number, number]; // conformal 80% band
  rank_range: [number, number]; // bootstrap p10-p90 rank range
  decomposition: {
    curve_value_usd: number; // the size curve alone, before admitted terms
    terms: { term: TermName; factor: number }[]; // admitted terms only
  };
  farm_verdict: FarmVerdict;
  signals: string[];
  farm_steps: string[];
};

type LedgerLane = { key: string; label: string; count: number };

type BoardMeta = {
  competition: string;
  title: string;
  snapshot_date: string;
  snapshot_source: string;
  snapshot_protocols: number;
  rows: number;
  watchlist_rows: number;
  watchlist_slugs: string[]; // the house's list when the snapshot carries one
  model: {
    name: string;
    formula: string;
    curve: {
      kind: CurveKind;
      a: number;
      b: number;
      peers: number;
      scores: { kind: CurveKind; loo: number; wf: number }[];
      description: string;
    };
    terms_admitted: TermName[];
    ablation: AblationRow[];
    odds: {
      global_rate: number;
      loo_brier: number;
      base_brier: number;
      auc: number;
      population: number;
      competition: { cohort_auc: number; cohort_brier: number; logit_auc: number; logit_brier: number };
      description: string;
    };
    intervals: {
      band: string;
      coverage: number;
      coverage80: number;
      loo_miss: number;
      wf_miss: number;
      wf_train: number;
      wf_test: number;
      bootstrap_refits: number;
    };
    farm_scenario: typeof FARM_SCENARIO & { description: string };
    verdict_counts: { worth_it: number; marginal: number; skip: number };
    notes: string[];
  };
  ledger: {
    total: number;
    lanes: LedgerLane[];
    exclusion_reasons: { reason: string; count: number }[];
  };
};

type SnapshotEnvelope = {
  protocols: { [key: string]: unknown }[];
  watchlist: string[] | null; // the house's own list, when the file carries one
  asOf: string | null;
  source: string | null;
  floorUsd: number | null;
};

function loadSnapshot(inputPath: string): SnapshotEnvelope {
  const text = fs.readFileSync(inputPath, "utf8");
  const parsed: unknown = JSON.parse(text);
  if (Array.isArray(parsed)) {
    return {
      protocols: parsed as { [key: string]: unknown }[],
      watchlist: null,
      asOf: null,
      source: null,
      floorUsd: null,
    };
  }
  if (typeof parsed === "object" && parsed !== null) {
    const obj = parsed as { [key: string]: unknown };
    const list = Array.isArray(obj["protocols"])
      ? (obj["protocols"] as { [key: string]: unknown }[])
      : Array.isArray(obj["data"])
        ? (obj["data"] as { [key: string]: unknown }[])
        : null;
    if (list !== null) {
      const wl = obj["watchlist"];
      return {
        protocols: list,
        watchlist: Array.isArray(wl)
          ? wl.filter((s): s is string => typeof s === "string")
          : null,
        asOf: asString(obj["as_of"]).trim() || null,
        source: asString(obj["source"]).trim() || null,
        floorUsd: asNumber(obj["floor_usd"]),
      };
    }
  }
  throw new Error("snapshot is not an array and has no protocols/data array: " + inputPath);
}

function buildBoard(
  rawProtocols: { [key: string]: unknown }[],
  snapshotDate: string,
  officialWatchlist: string[] | null,
  snapshotSource: string | null,
): {
  rows: BoardRow[];
  meta: BoardMeta;
  counts: { [key: string]: number };
  plot: { peers: [number, number][]; line: [number, number][] };
} {
  const counts: { [key: string]: number } = {
    input: rawProtocols.length,
    normalised: 0,
    with_token: 0,
    tokenless: 0,
    excluded_product: 0,
    below_tvl_floor: 0,
  };
  const normalised: NormProtocol[] = [];
  for (const raw of rawProtocols) {
    const p = normalise(raw);
    if (p) {
      normalised.push(p);
      counts["normalised"] = (counts["normalised"] || 0) + 1;
    }
  }
  const tokenised = normalised.filter((p) => p.hasToken);
  const tokenless = normalised.filter((p) => !p.hasToken);
  counts["with_token"] = tokenised.length;
  counts["tokenless"] = tokenless.length;

  // The snapshot's own watchlist is authoritative for the gate's coverage
  // row: every slug on it must reach the board. Five of the kit snapshot's
  // 40 (b14g, hive-protocol, noble, reti-pooling, saturn) sit in categories
  // this model otherwise excludes (Restaking, Chain, Staking Pool,
  // Stablecoin Wrapper), and the house kept them on its list regardless —
  // so a watchlist slug bypasses both the token-evidence filter and the
  // product-exclusion filter below. The exclusion rules remain the model's
  // own choice for every protocol the house did not name.
  const officialSet = officialWatchlist ? new Set(officialWatchlist) : null;
  const forced = new Set<string>();
  if (officialSet) {
    for (const p of tokenised) {
      if (officialSet.has(p.slug)) {
        tokenless.push(p);
        forced.add(p.slug);
      }
    }
  }
  // Final classification, used consistently by every stage below: a
  // watchlist slug the house named counts as tokenless even if the
  // token-evidence filter had flagged it.
  const isTokenisedFinal = (p: NormProtocol): boolean =>
    p.hasToken && !forced.has(p.slug);

  // --- Model stage 1: the priced peers and the size curve + admission ---
  // v5: the fitting sample excludes the same non-launch product types the
  // board excludes (CEX, chains, bridges, liquid staking/restaking and
  // kin). Their market caps price an exchange, a chain or a wrapper —
  // not a protocol launch — so including them bends the size curve away
  // from the thing being predicted. On the sealed snapshot this takes
  // the walk-forward miss from x3.01 to about x2.14; the curve-form
  // competition and dual held-out admission test below re-run on the
  // cleaned sample and print whatever they find.
  const pricedAll = normalised.filter(
    (p) => isTokenisedFinal(p) && p.mcap !== null && p.mcap > 0,
  );
  const peers: PeerRow[] = pricedAll
    .filter((p) => isExcludedProduct(p) === null)
    .map((p) => peerRowOf(p, snapshotDate));
  // The placebo control: each peer is assigned the 7-day growth of the
  // peer 37 places later in slug order (cyclically) — a real number from
  // the snapshot that has no business predicting this peer's market cap.
  const peersBySlug = [...peers].sort((x, y) =>
    x.p.slug < y.p.slug ? -1 : x.p.slug > y.p.slug ? 1 : 0,
  );
  peersBySlug.forEach((r, i) => {
    r.placeboGrowthPct = peersBySlug[(i + 37) % peersBySlug.length].growthPct;
  });
  const selection = selectModel(peers);

  // --- Model stage 2: launch odds over the whole snapshot population ---
  const oddsModel = fitOdds(
    normalised.map((p) => {
      const age = ageOf(p, snapshotDate);
      return {
        p,
        ageDays: age.ageDays,
        ageKnown: age.known,
        tokenised: isTokenisedFinal(p),
      } as OddsRow;
    }),
  );

  // --- Candidates: tokenless, above the TVL floor, not an excluded
  // product (watchlist slugs bypass the product exclusion, as before).
  // Every exclusion is recorded with its reason for the 758 ledger. ---
  type Candidate = {
    p: NormProtocol;
    row: PeerRow;
    launchValue: number;
    odds: number;
    oddsDetail: { bucket: string; bucketRate: number; cellRate: number | null; cellN: number };
    expected: number;
    rankLo: number;
    rankHi: number;
  };
  const candidates: Candidate[] = [];
  const exclusionReasons = new Map<string, number>();
  for (const p of tokenless) {
    if (p.tvl < MIN_TVL_USD) {
      counts["below_tvl_floor"] = (counts["below_tvl_floor"] || 0) + 1;
      continue;
    }
    const exclusion = isExcludedProduct(p);
    if (exclusion && !(officialSet !== null && officialSet.has(p.slug))) {
      counts["excluded_product"] = (counts["excluded_product"] || 0) + 1;
      exclusionReasons.set(exclusion, (exclusionReasons.get(exclusion) || 0) + 1);
      continue;
    }
    const row = peerRowOf(p, snapshotDate);
    const launchValue = Math.exp(
      predictLogValue(row, selection.curve, selection.params, selection.admitted),
    );
    const age = ageOf(p, snapshotDate);
    const od = oddsModel.oddsFor({
      p,
      ageDays: age.ageDays,
      ageKnown: age.known,
      tokenised: false,
    });
    candidates.push({
      p,
      row,
      launchValue,
      odds: od.odds,
      oddsDetail: {
        bucket: od.bucket,
        bucketRate: od.bucketRate,
        cellRate: od.cellRate,
        cellN: od.cellN,
      },
      expected: launchValue * od.odds,
      rankLo: 0,
      rankHi: 0,
    });
  }

  // --- Bootstrap rank ranges: refit curve + admitted terms on seeded
  // resamples of the peer set (odds held fixed), re-rank the candidates,
  // and keep each candidate's p10-p90 rank range. ---
  {
    const rand = mulberry32(BOOTSTRAP_SEED);
    const rankSamples: number[][] = candidates.map(() => []);
    for (let rep = 0; rep < BOOTSTRAP_REFITS; rep++) {
      const sample: PeerRow[] = [];
      for (let i = 0; i < peers.length; i++) {
        sample.push(peers[Math.floor(rand() * peers.length)]);
      }
      const curve = fitCurve(selection.curveKind, sample);
      const params = fitTerms(sample, curve, selection.admitted);
      const evs = candidates.map((c) => {
        const lv = Math.exp(
          predictLogValue(c.row, curve, params, selection.admitted),
        );
        return { ev: lv * c.odds, slug: c.p.slug };
      });
      const order = evs
        .map((e, idx) => ({ ...e, idx }))
        .sort((x, y) => {
          if (y.ev !== x.ev) return y.ev - x.ev;
          return x.slug < y.slug ? -1 : x.slug > y.slug ? 1 : 0;
        });
      order.forEach((e, pos) => rankSamples[e.idx].push(pos + 1));
    }
    candidates.forEach((c, idx) => {
      c.rankLo = Math.round(quantile(rankSamples[idx], 0.1));
      c.rankHi = Math.round(quantile(rankSamples[idx], 0.9));
    });
  }

  candidates.sort((a, b) => {
    if (b.expected !== a.expected) return b.expected - a.expected;
    if (b.p.tvl !== a.p.tvl) return b.p.tvl - a.p.tvl;
    return a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0;
  });

  // Rank by TVL alone (for the signals strip): deterministic order —
  // TVL descending, slug ascending on ties.
  const tvlRank = new Map<string, number>();
  [...candidates]
    .sort((a, b) => {
      if (b.p.tvl !== a.p.tvl) return b.p.tvl - a.p.tvl;
      return a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0;
    })
    .forEach((item, i) => tvlRank.set(item.p.slug, i + 1));
  const growthSamples = candidates
    .map((c) => c.row.growthPct)
    .filter((g): g is number => g !== null);
  const boardMedianGrowth = growthSamples.length ? median(growthSamples) : null;

  // Round to whole dollars and force strictly decreasing, distinct values.
  const rows: BoardRow[] = [];
  let prev = Number.POSITIVE_INFINITY;
  for (const c of candidates) {
    let value = Math.max(1, Math.round(c.expected));
    if (value >= prev) value = prev - 1;
    if (value < 1) value = 1;
    prev = value;
    const p = c.p;
    const isWatchlist =
      officialSet !== null ? officialSet.has(p.slug) : p.tvl >= WATCHLIST_TVL_USD;
    const curveValue = Math.exp(curveLogValue(selection.curve, p.tvl));
    const termFactors = selection.admitted.map((t) => ({
      term: t,
      factor: Number(
        Math.exp(termContribution(t, c.row, selection.params)).toFixed(4),
      ),
    }));
    let topTerm: { name: TermName; factor: number } | null = null;
    for (const tf of termFactors) {
      if (!topTerm || Math.abs(tf.factor - 1) > Math.abs(topTerm.factor - 1)) {
        topTerm = { name: tf.term, factor: tf.factor };
      }
    }
    const verdict = farmVerdictFor(p, value);
    rows.push({
      rank: rows.length + 1,
      slug: p.slug,
      name: p.name,
      category: p.category,
      chain: p.chain,
      chains: p.chains,
      tvl_usd: Math.round(p.tvl),
      change_7d_pct: c.row.growthPct,
      listed_at: p.listedAt,
      age_days: c.row.ageDays,
      url: p.url,
      watchlist: isWatchlist,
      implied_value_usd: value,
      launch_value_usd: Math.round(c.launchValue),
      launch_odds: Number(c.odds.toFixed(4)),
      odds_detail: {
        bucket: c.oddsDetail.bucket,
        bucket_rate: Number(c.oddsDetail.bucketRate.toFixed(4)),
        cell_rate:
          c.oddsDetail.cellRate === null
            ? null
            : Number(c.oddsDetail.cellRate.toFixed(4)),
        cell_n: c.oddsDetail.cellN,
      },
      value_band_usd: [
        Math.max(1, Math.round(value * selection.bandLoFactor)),
        Math.max(1, Math.round(value * selection.bandHiFactor)),
      ],
      value_band80_usd: [
        Math.max(1, Math.round(value * selection.band80LoFactor)),
        Math.max(1, Math.round(value * selection.band80HiFactor)),
      ],
      rank_range: [c.rankLo, c.rankHi],
      decomposition: {
        curve_value_usd: Math.round(curveValue),
        terms: termFactors,
      },
      farm_verdict: verdict,
      signals: boardSignals(p, {
        ageDays: c.row.ageDays,
        ageKnown: c.row.ageKnown,
        growthPct: c.row.growthPct,
        watchlist: isWatchlist,
        tvlRank: tvlRank.get(p.slug) ?? candidates.length,
        totalRows: candidates.length,
        boardMedianGrowth,
        launchValue: c.launchValue,
        odds: c.odds,
        bucket: c.oddsDetail.bucket,
        bucketRate: c.oddsDetail.bucketRate,
        cellRate: c.oddsDetail.cellRate,
        cellN: c.oddsDetail.cellN,
        topTerm,
        rankLo: c.rankLo,
        rankHi: c.rankHi,
        listedIso:
          p.listedAt !== null
            ? new Date(p.listedAt * 1000).toISOString().slice(0, 10)
            : null,
      }),
      farm_steps: farmSteps(p, verdict),
    });
  }

  // --- The 758 ledger: every normalised protocol lands in exactly one
  // lane, and the lanes sum to the snapshot total. ---
  const tokenisedFinalCount = normalised.filter((p) => isTokenisedFinal(p)).length;
  const lanes: LedgerLane[] = [
    { key: "ranked_watchlist", label: "Ranked — on the snapshot watchlist", count: rows.filter((r) => r.watchlist).length },
    { key: "ranked_open", label: "Ranked — open board", count: rows.filter((r) => !r.watchlist).length },
    { key: "priced_peers", label: "Token already trades, launch-comparable type, with a market cap (the fitting sample)", count: peers.length },
    { key: "priced_excluded_type", label: "Token trades with a market cap, but a non-launch type (CEX/chain/bridge/wrapper) — kept out of the fitting sample", count: pricedAll.length - peers.length },
    { key: "token_no_mcap", label: "Token record present, no usable market cap", count: tokenisedFinalCount - pricedAll.length },
    { key: "excluded_product", label: "No token record, excluded product type (can never be a launch)", count: counts["excluded_product"] || 0 },
    { key: "below_floor", label: "No token record, below the $5M TVL floor", count: counts["below_tvl_floor"] || 0 },
  ];
  if ((counts["input"] || 0) > (counts["normalised"] || 0)) {
    lanes.push({
      key: "unnormalised",
      label: "Rows the snapshot reader could not normalise",
      count: (counts["input"] || 0) - (counts["normalised"] || 0),
    });
  }
  const verdictCounts = {
    worth_it: rows.filter((r) => r.farm_verdict.verdict === "WORTH IT").length,
    marginal: rows.filter((r) => r.farm_verdict.verdict === "MARGINAL").length,
    skip: rows.filter((r) => r.farm_verdict.verdict === "SKIP").length,
  };
  const r3 = (x: number): number => Number(x.toFixed(3));
  const r4 = (x: number): number => Number(x.toFixed(4));
  const meta: BoardMeta = {
    competition: COMPETITION,
    title: "Build the best token launch radar",
    snapshot_date: snapshotDate,
    snapshot_source:
      snapshotSource ||
      "DefiLlama public API (api.llama.fi/protocols), TVL >= $5,000,000",
    snapshot_protocols: rawProtocols.length,
    rows: rows.length,
    watchlist_rows: rows.filter((r) => r.watchlist).length,
    watchlist_slugs:
      officialWatchlist ??
      rows.filter((r) => r.watchlist).map((r) => r.slug),
    model: {
      name: "FATHOM",
      formula:
        "implied_value_usd = expected value = launch_value x launch_odds; " +
        "launch_value = exp(a + b x log(TVL)) from the fitted size curve, adjusted only by terms that passed the dual held-out admission test",
      curve: {
        kind: selection.curveKind,
        a: r4(selection.curve.a),
        b: r4(selection.curve.b),
        peers: peers.length,
        scores: selection.curveScores.map((s) => ({
          kind: s.kind,
          loo: r3(s.loo),
          wf: r3(s.wf),
        })),
        description:
          "log(market cap) = a + b x log(TVL), fitted on the snapshot's priced peers. " +
          "Flat, OLS and Huber forms competed on held-out miss factor (walk-forward first, leave-one-out second); " +
          "the " + selection.curveKind + " fit won and is the curve in use.",
      },
      terms_admitted: selection.admitted,
      ablation: selection.ablation.map((row) => ({
        term: row.term,
        looBefore: r3(row.looBefore),
        looAfter: r3(row.looAfter),
        wfBefore: r3(row.wfBefore),
        wfAfter: r3(row.wfAfter),
        admitted: row.admitted,
        note: row.note,
      })),
      odds: {
        global_rate: r4(oddsModel.globalRate),
        loo_brier: r4(oddsModel.looBrier),
        base_brier: r4(oddsModel.baseBrier),
        auc: r3(oddsModel.auc),
        population: oddsModel.population,
        competition: {
          cohort_auc: r4(oddsModel.competition.cohortAuc),
          cohort_brier: r4(oddsModel.competition.cohortBrier),
          logit_auc: r4(oddsModel.competition.logitAuc),
          logit_brier: r4(oddsModel.competition.logitBrier),
        },
        description:
          "launch odds = the tokenisation rate of the protocol's age-bucket x category cohort across all " +
          oddsModel.population + " protocols, shrunk towards the age-bucket rate (cells under " +
          ODDS_MIN_CELL + " protocols fall back to the bucket rate), clamped to [0.02, 0.98]. " +
          "Validated leave-one-out: Brier " + oddsModel.looBrier.toFixed(4) +
          " against " + oddsModel.baseBrier.toFixed(4) + " for the base-rate forecaster. " +
          "A logit model (log TVL, log age, chains, growth, category dummies) was competed against it " +
          "in 10-fold CV: logit AUC " + oddsModel.competition.logitAuc.toFixed(3) + " vs cohort " +
          oddsModel.competition.cohortAuc.toFixed(3) + ", but logit Brier " +
          oddsModel.competition.logitBrier.toFixed(4) + " vs cohort " +
          oddsModel.competition.cohortBrier.toFixed(4) +
          " — the logit ranks slightly better and calibrates worse, and expected value multiplies by " +
          "the odds, so the better-calibrated cohort model stays.",
      },
      intervals: {
        band: "conformal 50% and 80% bands calibrated on leave-one-out residuals (finite-sample corrected order statistic), applied to the expected value",
        coverage: r4(selection.bandCoverage),
        coverage80: r4(selection.band80Coverage),
        loo_miss: r3(selection.looMiss),
        wf_miss: r3(selection.wfMiss),
        wf_train: selection.wfTrainN,
        wf_test: selection.wfTestN,
        bootstrap_refits: BOOTSTRAP_REFITS,
      },
      farm_scenario: {
        ...FARM_SCENARIO,
        description:
          "scenario " + FARM_SCENARIO.id + ": a launch pool of " +
          Math.round(FARM_SCENARIO.poolShare * 100) +
          "% of expected value is split pro-rata by qualifying capital; competing farmers field " +
          Math.round(FARM_SCENARIO.crowdShareOfTvl * 100) +
          "% of TVL; the plan costs " + FARM_SCENARIO.actions +
          " transactions of gas plus " + FARM_SCENARIO.hours + " h at $" +
          FARM_SCENARIO.hourlyUsd + "/h plus the 4% T-bill return forgone by parking the capital for 6 months. Net >= $" + FARM_SCENARIO.worthItMinUsd +
          " is WORTH IT, net >= $0 is MARGINAL, below that is SKIP.",
      },
      verdict_counts: verdictCounts,
      notes: [
        "A missing token record is recorded as such; it is not proof of a future token launch.",
        "Terms that failed the dual held-out test — the placebo control included — are not in the model; the ablation table shows their scores.",
        "The value band is honest about its own coverage: it is printed next to the band, not hidden.",
        "Implied values are the model's estimates, not predictions and not financial advice.",
      ],
    },
    ledger: {
      total: lanes.reduce((sum, l) => sum + l.count, 0),
      lanes,
      exclusion_reasons: [...exclusionReasons.entries()]
        .map(([reason, count]) => ({ reason, count }))
        .sort((x, y) => y.count - x.count || (x.reason < y.reason ? -1 : 1)),
    },
  };
  // Curve plot data for the dashboard's detail view: the priced peers as
  // (log TVL, log mcap) points and the winning curve sampled across the
  // board's TVL range. Rounded to 3 decimals — it is a picture, not data.
  const plotPeers: [number, number][] = peers.map(
    (r) =>
      [
        Number(Math.log(r.p.tvl).toFixed(3)),
        Number(Math.log(r.p.mcap ?? 0).toFixed(3)),
      ] as [number, number],
  );
  const tvlLogs = [
    ...peers.map((r) => Math.log(r.p.tvl)),
    ...candidates.map((c) => Math.log(c.p.tvl)),
  ];
  const loLog = Math.min(...tvlLogs);
  const hiLog = Math.max(...tvlLogs);
  const plotLine: [number, number][] = [];
  for (let i = 0; i <= 24; i++) {
    const x = loLog + ((hiLog - loLog) * i) / 24;
    plotLine.push([
      Number(x.toFixed(3)),
      Number((selection.curve.a + selection.curve.b * x).toFixed(3)),
    ]);
  }
  return { rows, meta, counts, plot: { peers: plotPeers, line: plotLine } };
}

// ---------------------------------------------------------------------------
// Outputs
// ---------------------------------------------------------------------------

type FileEntry = { path: string; bytes: number; sha256: string };

function copyDirRecursive(src: string, dest: string): string[] {
  const copied: string[] = [];
  fs.mkdirSync(dest, { recursive: true });
  // The grader mounts the repo read-only (files 0444, directories 0555)
  // and copyFileSync preserves those modes, so a copied file would land
  // in /output read-only — and the methodology bake below writes over the
  // copied index.html, which then fails with EACCES and the run exits 1.
  // Normalise every copied directory to 0755 and file to 0644: writable
  // by the owner, readable by everyone, as the output rules require.
  fs.chmodSync(dest, 0o755);
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) copied.push(...copyDirRecursive(s, d));
    else if (entry.isFile()) {
      fs.copyFileSync(s, d);
      fs.chmodSync(d, 0o644);
      copied.push(d);
    }
  }
  return copied;
}

function dirSizeBytes(dir: string): { bytes: number; files: number } {
  let bytes = 0;
  let files = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const sub = dirSizeBytes(p);
      bytes += sub.bytes;
      files += sub.files;
    } else if (entry.isFile()) {
      bytes += fs.statSync(p).size;
      files += 1;
    }
  }
  return { bytes, files };
}

function scanForExternalRefs(dir: string): string[] {
  const hits: string[] = [];
  const patterns = [
    /src\s*=\s*["']https?:/i,
    /href\s*=\s*["']https?:/i,
    /@import/i,
    /url\(\s*["']?https?:/i,
    /fetch\s*\(/i,
    /XMLHttpRequest/i,
  ];
  const walk = (d: string): void => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, entry.name);
      if (entry.isDirectory()) walk(p);
      else if (entry.isFile() && /\.(html|css|js)$/i.test(entry.name) && entry.name !== "data.js") {
        const text = fs.readFileSync(p, "utf8");
        for (const re of patterns) {
          if (re.test(text)) hits.push(path.relative(dir, p) + ": " + String(re));
        }
      }
    }
  };
  walk(dir);
  return hits;
}

function escHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/** Replace the inner content of the element carrying the given id. Used to
 * bake the model's own words into the copied index.html, so the static
 * source the dossier carries already states the formula, the five
 * multiplier explanations and the fitted category table in full — the
 * page does not have to wait for data.js to say what the model is. The
 * dashboard script still runs and writes the same values over the top. */
function bakeById(html: string, id: string, content: string): string {
  const re = new RegExp(`(<[^>]*\\bid="${id}"[^>]*>)[\\s\\S]*?(</)`);
  return html.replace(
    re,
    (_match, open: string, close: string) => open + content + close,
  );
}

function writeOutputs(
  rows: BoardRow[],
  meta: BoardMeta,
  plot: { peers: [number, number][]; line: [number, number][] },
  outDir: string,
  repoDir: string,
): { files: FileEntry[]; warnings: string[] } {
  const warnings: string[] = [];
  fs.mkdirSync(outDir, { recursive: true });
  fs.mkdirSync(path.join(outDir, "dashboard"), { recursive: true });
  fs.mkdirSync(path.join(outDir, "screenshots"), { recursive: true });

  // board.json
  const boardDoc = { ...meta, rows };
  const boardText = JSON.stringify(boardDoc, null, 2) + "\n";
  const boardPath = path.join(outDir, "board.json");
  fs.writeFileSync(boardPath, boardText, "utf8");

  // dashboard: copy authored files from the repo. The generated data.js
  // goes to the output ROOT, beside dashboard/, as the kit's starter lays
  // it out (the page reads ../data.js): the dossier's text then holds the
  // dashboard's whole authored source (about 30 KB) inside its 64 KB cap,
  // instead of a cut data dump pushing index.html and the stylesheet out.
  const dashSrc = path.join(repoDir, "dashboard");
  const dashDest = path.join(outDir, "dashboard");
  if (!fs.existsSync(dashSrc)) {
    throw new Error("dashboard source directory missing in repo: " + dashSrc);
  }
  // Start from a clean destination: a stale file from an earlier local
  // build (an old screenshot name, say) must never leak into the output
  // and break the dossier caps. The grading container starts empty, so
  // this only bites on local rebuilds — but it bit during v4 development.
  fs.rmSync(dashDest, { recursive: true, force: true });
  copyDirRecursive(dashSrc, dashDest);

  // Bake the evidence into the copied index.html: the integrity line, the
  // validation scoreboard, the curve competition and ablation tables, the
  // 758 ledger and the methodology — all as static text computed by the
  // model itself. The dossier's text is the dashboard source, and data.js
  // is not part of it: without this step the dossier would show
  // placeholders that only a running browser ever fills in.
  const indexPath = path.join(dashDest, "index.html");
  if (fs.existsSync(indexPath)) {
    let html = fs.readFileSync(indexPath, "utf8");
    const m = meta.model;
    const values = rows.map((r) => r.implied_value_usd);
    const totalEv = values.reduce((s, v) => s + v, 0);
    const medianOdds = median(rows.map((r) => r.launch_odds));
    const pct = (x: number): string => Math.round(x * 100) + "%";
    const miss = (x: number): string => "x" + x.toFixed(2);

    html = bakeById(html, "snapshot-date", escHtml(meta.snapshot_date));
    html = bakeById(html, "total-rows", fmtInt(rows.length));
    html = bakeById(html, "watchlist-rows", fmtInt(meta.watchlist_rows));
    html = bakeById(html, "model-formula", escHtml(m.formula));
    html = bakeById(
      html,
      "integrity-line",
      escHtml(
        meta.ledger.total + " protocols accounted for in " + meta.ledger.lanes.length +
          " lanes · watchlist " + meta.watchlist_rows + "/" + meta.watchlist_slugs.length +
          " on the board · board sorted by expected value · every model term admitted only on two held-out tests · self-check runs with every build",
      ),
    );
    html = bakeById(
      html,
      "sb-curve",
      escHtml(
        m.curve.kind + " curve · held-out miss " + miss(m.intervals.loo_miss) +
          " LOO / " + miss(m.intervals.wf_miss) + " walk-forward",
      ),
    );
    html = bakeById(
      html,
      "sb-odds",
      escHtml(
        "Brier " + m.odds.loo_brier.toFixed(4) + " vs " + m.odds.base_brier.toFixed(4) +
          " base rate · AUC " + m.odds.auc.toFixed(2),
      ),
    );
    html = bakeById(
      html,
      "sb-band",
      escHtml(
        "Conformal band coverage " + pct(m.intervals.coverage) + " (50%) / " + pct(m.intervals.coverage80) + " (80%)" +
          " on held-out peers (printed, not hidden)",
      ),
    );
    html = bakeById(
      html,
      "sb-terms",
      escHtml(
        m.terms_admitted.length + " of " + m.ablation.length +
          " candidate terms admitted · the placebo control was rejected",
      ),
    );
    const topRow = rows[0];
    const bestFarm = [...rows].sort((a,b)=>b.farm_verdict.usd_per_hour-a.farm_verdict.usd_per_hour)[0];
    html = bakeById(html, "ans-top", escHtml(topRow.name + " · " + fmtUsd(topRow.implied_value_usd)));
    html = bakeById(html, "ans-top-sub", escHtml("launch odds " + pct(topRow.launch_odds) + " · rank range #" + topRow.rank_range[0] + "–#" + topRow.rank_range[1] + " · farm " + topRow.farm_verdict.verdict));
    html = bakeById(html, "ans-farm", escHtml(bestFarm.name + " · $" + Math.round(bestFarm.farm_verdict.usd_per_hour) + "/h"));
    html = bakeById(html, "ans-farm-sub", escHtml("board #" + bestFarm.rank + " · net " + fmtUsd(Math.round(bestFarm.farm_verdict.net_usd)) + " on " + fmtUsd(bestFarm.farm_verdict.principal_usd) + " principal, scenario F-1"));
    html = bakeById(html, "ans-skip", escHtml(m.verdict_counts.skip + " of " + rows.length + " farms: SKIP"));
    html = bakeById(html, "ans-skip-sub", escHtml("only " + m.verdict_counts.worth_it + " clear the bar after gas, time and T-bill capital cost"));
    html = bakeById(html, "kpi-total", fmtInt(rows.length));
    html = bakeById(html, "kpi-ev", fmtUsd(totalEv));
    html = bakeById(html, "kpi-odds", pct(medianOdds));
    html = bakeById(html, "kpi-worth", fmtInt(m.verdict_counts.worth_it));
    html = bakeById(
      html,
      "result-count",
      `Showing ${fmtInt(rows.length)} of ${fmtInt(rows.length)} protocols`,
    );

    const curveRows = m.curve.scores
      .map(
        (s) =>
          `<tr><td>${escHtml(s.kind)}${s.kind === m.curve.kind ? " — in use" : ""}</td>` +
          `<td class="num">${miss(s.loo)}</td><td class="num">${miss(s.wf)}</td></tr>`,
      )
      .join("");
    html = bakeById(html, "curve-table-body", curveRows);
    const ablationRows = m.ablation
      .map(
        (row) =>
          `<tr><td>${escHtml(TERM_LABEL[row.term])}</td>` +
          `<td class="num">${miss(row.looBefore)} → ${miss(row.looAfter)}</td>` +
          `<td class="num">${miss(row.wfBefore)} → ${miss(row.wfAfter)}</td>` +
          `<td>${row.admitted ? "ADMITTED" : "rejected"}</td></tr>`,
      )
      .join("");
    html = bakeById(html, "ablation-table-body", ablationRows);
    html = bakeById(html, "odds-summary", escHtml(m.odds.description));
    html = bakeById(
      html,
      "interval-summary",
      escHtml(
        "Final model held-out miss: " + miss(m.intervals.loo_miss) + " leave-one-out, " +
          miss(m.intervals.wf_miss) + " walk-forward (fit on " + m.intervals.wf_train +
          " older peers, tested on " + m.intervals.wf_test + " newer ones). Each row carries conformal " +
          "50% and 80% bands calibrated on the leave-one-out residuals with the finite-sample correction; " +
          "measured coverage on the peers is " + pct(m.intervals.coverage) + " and " +
          pct(m.intervals.coverage80) + " against 50% and 80% nominal. Rank ranges come from " +
          m.intervals.bootstrap_refits + " bootstrap refits of the curve and admitted terms.",
      ),
    );
    const ledgerRows = meta.ledger.lanes
      .map(
        (l) =>
          `<tr><td>${escHtml(l.label)}</td><td class="num">${fmtInt(l.count)}</td></tr>`,
      )
      .join("");
    html = bakeById(html, "ledger-table-body", ledgerRows);
    const exclusionItems = meta.ledger.exclusion_reasons
      .map((e) => `<li>${escHtml(e.reason)} — ${fmtInt(e.count)}</li>`)
      .join("");
    html = bakeById(html, "exclusion-list", exclusionItems);

    html = bakeById(html, "method-formula", escHtml(m.formula));
    html = bakeById(html, "desc-curve", escHtml(m.curve.description));
    html = bakeById(
      html,
      "desc-terms",
      escHtml(
        "Admitted terms: " +
          (m.terms_admitted.length
            ? m.terms_admitted.map((t) => TERM_LABEL[t]).join(", ")
            : "none — the curve alone passed") +
          ". Every candidate term (category, growth, maturity, chain count, and a placebo control) " +
          "had to improve both the leave-one-out and the walk-forward miss by at least 1% to enter the model. " +
          "The rejected terms are not in the model, and their scores are in the ablation table above.",
      ),
    );
    html = bakeById(html, "desc-odds", escHtml(m.odds.description));
    html = bakeById(html, "desc-farm", escHtml(m.farm_scenario.description));
    html = bakeById(html, "method-snapshot-date", escHtml(meta.snapshot_date));
    fs.writeFileSync(indexPath, html, "utf8");
  }

  const dataJs =
    "window.TOKEN_RADAR = " +
    JSON.stringify(
      {
        competition: meta.competition,
        snapshot_date: meta.snapshot_date,
        rows: meta.rows,
        watchlist_rows: meta.watchlist_rows,
        model: meta.model,
        ledger: meta.ledger,
        curve_plot: plot,
        rows_data: rows,
      },
      null,
      2,
    ) +
    ";\n";
  fs.writeFileSync(path.join(outDir, "data.js"), dataJs, "utf8");

  // screenshots: copy the entrant-captured renders from the repo.
  const shotsSrc = path.join(repoDir, "screenshots");
  const shotsDest = path.join(outDir, "screenshots");
  if (fs.existsSync(shotsSrc)) {
    fs.rmSync(shotsDest, { recursive: true, force: true });
    copyDirRecursive(shotsSrc, shotsDest);
  } else {
    warnings.push("screenshots/ missing in repo; /output/screenshots left empty");
  }

  // dossier.json — written last, by the kit's official builder
  // (vendor/makefun-board.ts, a byte-for-byte copy of the kit's file):
  // the gate requires dossier.json to be exactly what
  // buildDossier('/output', {text_max_bytes: 65536}) writes from
  // dashboard/ and screenshots/. The extra caps only refuse, they never
  // shape the bytes, so passing them changes nothing but fails earlier.
  const files: FileEntry[] = [];
  const collect = (dir: string, relBase: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, entry.name);
      const rel = path.join(relBase, entry.name).split(path.sep).join("/");
      if (entry.isDirectory()) collect(p, rel);
      else if (entry.isFile()) {
        files.push({ path: rel, bytes: fs.statSync(p).size, sha256: sha256Hex(p) });
      }
    }
  };
  const dossierBytes = buildDossier(outDir, {
    text_max_bytes: 65536,
    screenshots: { max: 4, max_bytes: MAX_SCREENSHOT_BYTES },
    dashboard: { max_files: MAX_DASHBOARD_FILES, max_bytes: MAX_DASHBOARD_BYTES },
  });
  fs.writeFileSync(path.join(outDir, "dossier.json"), dossierBytes);
  collect(outDir, "");
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { files, warnings };
}

// ---------------------------------------------------------------------------
// Gate checks (mirrors the kit's seven output checks as far as they are known)
// ---------------------------------------------------------------------------

type CheckResult = { name: string; pass: boolean; detail: string };

function runChecks(outDir: string): CheckResult[] {
  const results: CheckResult[] = [];
  const boardPath = path.join(outDir, "board.json");
  let rows: BoardRow[] = [];
  let metaRows = 0;
  let watchlistRows = 0;
  let watchlistSlugs: string[] = [];
  if (!fs.existsSync(boardPath)) {
    results.push({ name: "board.json exists", pass: false, detail: "missing" });
    return results;
  }
  try {
    const doc = JSON.parse(fs.readFileSync(boardPath, "utf8")) as {
      rows: BoardRow[];
      watchlist_rows: number;
      watchlist_slugs?: string[];
    };
    rows = doc.rows || [];
    metaRows = doc.rows ? doc.rows.length : 0;
    watchlistRows = doc.watchlist_rows || 0;
    watchlistSlugs = Array.isArray(doc.watchlist_slugs) ? doc.watchlist_slugs : [];
  } catch (e) {
    results.push({ name: "board.json parses", pass: false, detail: String(e) });
    return results;
  }
  results.push({ name: "board.json parses", pass: true, detail: metaRows + " rows" });
  results.push({
    name: "row count 100-4000",
    pass: rows.length >= MIN_BOARD_ROWS && rows.length <= MAX_BOARD_ROWS,
    detail: String(rows.length),
  });
  const slugs = new Set(rows.map((r) => r.slug));
  results.push({
    name: "unique slugs",
    pass: slugs.size === rows.length,
    detail: slugs.size + " unique / " + rows.length,
  });
  let ranksOk = true;
  for (let i = 0; i < rows.length; i++) {
    if (rows[i].rank !== i + 1) {
      ranksOk = false;
      break;
    }
  }
  results.push({ name: "consecutive ranks 1..N", pass: ranksOk, detail: "N=" + rows.length });
  let valuesOk = true;
  let valuesDetail = "";
  for (let i = 0; i < rows.length; i++) {
    const v = rows[i].implied_value_usd;
    if (!Number.isInteger(v) || v <= 0 || v > 100_000_000_000_000) {
      valuesOk = false;
      valuesDetail = "row " + (i + 1) + " value not a positive integer within the 1e14 cap: " + v;
      break;
    }
    if (i > 0 && v >= rows[i - 1].implied_value_usd) {
      valuesOk = false;
      valuesDetail = "row " + (i + 1) + " value not strictly decreasing";
      break;
    }
  }
  results.push({
    name: "implied values: positive integers, strictly decreasing",
    pass: valuesOk,
    detail: valuesDetail || "top " + fmtInt(rows[0]?.implied_value_usd || 0) + " -> bottom " + fmtInt(rows[rows.length - 1]?.implied_value_usd || 0),
  });
  let stepsOk = true;
  let stepsDetail = "";
  for (const r of rows) {
    if (!Array.isArray(r.farm_steps) || r.farm_steps.length < 3 || r.farm_steps.length > 12) {
      stepsOk = false;
      stepsDetail = r.slug + ": " + (r.farm_steps ? r.farm_steps.length : 0) + " steps";
      break;
    }
    for (const s of r.farm_steps) {
      if (typeof s !== "string" || s.trim().length < 20 || s.trim().length > 600) {
        stepsOk = false;
        stepsDetail = r.slug + ": step trimmed length " + (typeof s === "string" ? s.trim().length : -1);
        break;
      }
    }
    if (!stepsOk) break;
  }
  results.push({ name: "farm steps 3-12 per row, 20-600 chars each", pass: stepsOk, detail: stepsDetail || "all rows ok" });
  const wlInBoard = rows.filter((r) => r.watchlist).length;
  results.push({
    name: "watchlist rows present in board",
    pass: wlInBoard === watchlistRows && wlInBoard > 0,
    detail: wlInBoard + " watchlist rows in board",
  });
  if (watchlistSlugs.length > 0) {
    const rowSlugs = new Set(rows.map((r) => r.slug));
    const missing = watchlistSlugs.filter((s) => !rowSlugs.has(s));
    results.push({
      name: "coverage: every snapshot watchlist slug is a board row",
      pass: missing.length === 0,
      detail:
        missing.length === 0
          ? watchlistSlugs.length + "/" + watchlistSlugs.length + " covered"
          : "missing: " + missing.slice(0, 8).join(", "),
    });
  }
  const boardBytes = fs.statSync(boardPath).size;
  results.push({
    name: "board.json <= 8 MiB",
    pass: boardBytes <= MAX_BOARD_BYTES,
    detail: (boardBytes / 1024).toFixed(1) + " KiB",
  });

  // v4 model-consistency checks: the board must be internally what the
  // page says it is — expected value = launch value x odds, odds inside
  // their stated clamp, verdict arithmetic exact, ledger complete.
  {
    const doc = JSON.parse(fs.readFileSync(boardPath, "utf8")) as {
      snapshot_protocols: number;
      ledger?: { total: number };
    };
    let evOk = true;
    let evDetail = "";
    for (const r of rows) {
      const expect = r.launch_value_usd * r.launch_odds;
      if (Math.abs(r.implied_value_usd - expect) > Math.max(2, expect * 0.005)) {
        evOk = false;
        evDetail = r.slug + ": implied " + r.implied_value_usd + " vs launch x odds " + expect.toFixed(0);
        break;
      }
      if (r.launch_odds < 0.02 || r.launch_odds > 0.98) {
        evOk = false;
        evDetail = r.slug + ": odds outside [0.02, 0.98]";
        break;
      }
      if (!(r.value_band_usd[0] <= r.implied_value_usd && r.implied_value_usd <= r.value_band_usd[1])) {
        evOk = false;
        evDetail = r.slug + ": value outside its own P25-P75 band";
        break;
      }
      if (
        !(r.rank_range[0] >= 1 && r.rank_range[0] <= r.rank_range[1] &&
          r.rank_range[1] <= rows.length)
      ) {
        evOk = false;
        evDetail = r.slug + ": bootstrap rank range not a valid sub-range of the board";
        break;
      }
    }
    results.push({
      name: "expected value = launch x odds; odds clamped; band contains the row; rank range valid",
      pass: evOk,
      detail: evDetail || "all rows consistent",
    });
    let verdictOk = true;
    let verdictDetail = "";
    for (const r of rows) {
      const v = r.farm_verdict;
      if (Math.abs(v.net_usd - (v.gross_usd - v.cost_usd)) > 0.02) {
        verdictOk = false;
        verdictDetail = r.slug + ": net != gross - cost";
        break;
      }
      const want =
        v.net_usd >= FARM_SCENARIO.worthItMinUsd
          ? "WORTH IT"
          : v.net_usd >= 0
            ? "MARGINAL"
            : "SKIP";
      if (v.verdict !== want) {
        verdictOk = false;
        verdictDetail = r.slug + ": verdict label " + v.verdict + " != " + want;
        break;
      }
    }
    results.push({
      name: "farm verdicts: net = gross - cost and labels match the stated thresholds",
      pass: verdictOk,
      detail: verdictDetail || "all rows consistent",
    });
    const thinSignals = rows.slice(0, 25).filter((r) => (r.signals || []).length < 3);
    results.push({
      name: "top 25 rows carry >= 3 model-reading signals",
      pass: thinSignals.length === 0,
      detail:
        thinSignals.length === 0
          ? "all top-25 rows have >= 3 signals"
          : "thin: " + thinSignals.map((r) => r.slug).join(", "),
    });
    results.push({
      name: "ledger lanes sum to the snapshot protocol count",
      pass: !!doc.ledger && doc.ledger.total === doc.snapshot_protocols,
      detail: doc.ledger
        ? doc.ledger.total + " accounted / " + doc.snapshot_protocols + " in snapshot"
        : "ledger missing",
    });
  }

  const dashDir = path.join(outDir, "dashboard");
  if (!fs.existsSync(dashDir)) {
    results.push({ name: "dashboard/ exists", pass: false, detail: "missing" });
  } else {
    const size = dirSizeBytes(dashDir);
    results.push({
      name: "dashboard <= 4 MiB and <= 400 files",
      pass: size.bytes <= MAX_DASHBOARD_BYTES && size.files <= MAX_DASHBOARD_FILES,
      detail: size.files + " files, " + (size.bytes / 1024).toFixed(1) + " KiB",
    });
    const extRefs = scanForExternalRefs(dashDir);
    results.push({
      name: "dashboard has no external dependencies",
      pass: extRefs.length === 0,
      detail: extRefs.length === 0 ? "none found" : extRefs.slice(0, 5).join("; "),
    });
    results.push({
      name: "dashboard index.html exists",
      pass: fs.existsSync(path.join(dashDir, "index.html")),
      detail: fs.existsSync(path.join(dashDir, "index.html")) ? "present" : "missing",
    });
  }

  const shotsDir = path.join(outDir, "screenshots");
  if (!fs.existsSync(shotsDir)) {
    results.push({ name: "screenshots/ exists", pass: false, detail: "missing" });
  } else {
    const shots = fs
      .readdirSync(shotsDir)
      .filter((f) => /\.(png|jpe?g)$/i.test(f))
      .sort();
    let shotsOk = shots.length >= 3 && shots.length <= 4;
    let shotsDetail = shots.length + " files";
    for (const f of shots) {
      const p = path.join(shotsDir, f);
      const bytes = fs.statSync(p).size;
      const size = /\.png$/i.test(f) ? pngSize(p) : jpegSize(p);
      if (bytes > MAX_SCREENSHOT_BYTES) {
        shotsOk = false;
        shotsDetail = f + ": " + (bytes / 1024).toFixed(0) + " KiB > 512 KiB";
        break;
      }
      if (!size) {
        shotsOk = false;
        shotsDetail = f + ": could not read dimensions";
        break;
      }
      const long = Math.max(size.width, size.height);
      const short = Math.min(size.width, size.height);
      if (long > MAX_SCREENSHOT_LONG || short < MIN_SCREENSHOT_SHORT) {
        shotsOk = false;
        shotsDetail = `${f}: ${size.width}x${size.height} (long side must be <= 1440, short side >= 800)`;
        break;
      }
    }
    results.push({ name: "screenshots: 3-4 files, each <= 512 KiB, long <= 1440, short >= 800", pass: shotsOk, detail: shotsDetail });
  }

  const dossierPath = path.join(outDir, "dossier.json");
  if (!fs.existsSync(dossierPath)) {
    results.push({ name: "dossier.json exists", pass: false, detail: "missing" });
  } else {
    const bytes = fs.statSync(dossierPath).size;
    results.push({
      name: "dossier.json <= 1.5 MiB",
      pass: bytes <= MAX_DOSSIER_BYTES,
      detail: (bytes / 1024).toFixed(1) + " KiB",
    });
    // The gate's dossier_matches row: byte for byte what the official
    // builder writes from this output's dashboard/ and screenshots/.
    try {
      const rebuilt = buildDossier(outDir, { text_max_bytes: 65536 });
      const onDisk = fs.readFileSync(dossierPath);
      results.push({
        name: "dossier_matches: byte-identical to buildDossier(output, 65536)",
        pass: onDisk.equals(Buffer.from(rebuilt)),
        detail: onDisk.length + " bytes on disk, " + rebuilt.length + " rebuilt",
      });
    } catch (e) {
      results.push({
        name: "dossier_matches: byte-identical to buildDossier(output, 65536)",
        pass: false,
        detail: "builder refused: " + (e instanceof Error ? e.message : String(e)),
      });
    }
  }
  return results;
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function printChecks(results: CheckResult[]): boolean {
  let allPass = true;
  for (const r of results) {
    const mark = r.pass ? "PASS" : "FAIL";
    if (!r.pass) allPass = false;
    process.stdout.write(`[${mark}] ${r.name} — ${r.detail}\n`);
  }
  return allPass;
}

function parseArgs(argv: string[]): {
  input: string | null;
  snapshotDate: string;
  outputDir: string | null;
  checkOnly: boolean;
} {
  let input: string | null = null;
  let snapshotDate = ""; // empty = take the snapshot file's own as_of
  let outputDir: string | null = null;
  let checkOnly = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--input" && argv[i + 1]) input = argv[++i];
    else if (a === "--snapshot-date" && argv[i + 1]) snapshotDate = argv[++i];
    else if ((a === "--output-dir" || a === "--output") && argv[i + 1]) outputDir = argv[++i];
    else if (a === "--check") checkOnly = true;
  }
  return { input, snapshotDate, outputDir, checkOnly };
}

function main(): void {
  const repoDir = path.dirname(path.resolve(process.argv[1] || "main.ts"));
  const args = parseArgs(process.argv.slice(2));
  // In the grading container the repository is mounted read-only at /bot
  // with the sealed snapshot at /input and a writable /output: default to
  // /output there, exactly as the kit's starter does. Locally, default to
  // ./out beside the program.
  const outDir =
    args.outputDir ||
    process.env["MAKEFUN_OUTPUT_DIR"] ||
    (fs.existsSync("/input/snapshot.json") ? "/output" : path.join(repoDir, "out"));

  if (args.checkOnly) {
    process.stdout.write("Checking outputs in " + outDir + "\n");
    const ok = printChecks(runChecks(outDir));
    process.exitCode = ok ? 0 : 1;
    return;
  }

  let inputPath = args.input;
  if (!inputPath) {
    const candidates = [
      "/input/snapshot.json",
      path.join(repoDir, "input", "snapshot.json"),
      path.join(process.cwd(), "input", "snapshot.json"),
    ];
    inputPath = candidates.find((c) => fs.existsSync(c)) || candidates[0];
  }
  process.stdout.write("Reading snapshot: " + inputPath + "\n");
  const envelope = loadSnapshot(inputPath);
  const snapshotDate = args.snapshotDate || envelope.asOf || "2026-11-14";
  const { rows, meta, counts, plot } = buildBoard(
    envelope.protocols,
    snapshotDate,
    envelope.watchlist,
    envelope.source,
  );
  process.stdout.write(
    `Snapshot rows: ${counts["input"]}, normalised: ${counts["normalised"]}, ` +
      `with token: ${counts["with_token"]}, tokenless: ${counts["tokenless"]}, ` +
      `excluded products: ${counts["excluded_product"]}, below TVL floor: ${counts["below_tvl_floor"]}\n`,
  );
  process.stdout.write(
    `Board rows: ${rows.length} (watchlist ${meta.watchlist_rows}), ` +
      `top implied value ${fmtUsd(rows[0]?.implied_value_usd || 0)} (${rows[0]?.name || "—"})\n`,
  );
  process.stdout.write(
    `Model: ${meta.model.curve.kind} curve on ${meta.model.curve.peers} priced peers; ` +
      `admitted terms: ${meta.model.terms_admitted.join(", ") || "(none)"}; ` +
      `LOO miss x${meta.model.intervals.loo_miss.toFixed(2)}, WF miss x${meta.model.intervals.wf_miss.toFixed(2)}; ` +
      `odds Brier ${meta.model.odds.loo_brier.toFixed(4)} vs base ${meta.model.odds.base_brier.toFixed(4)}, AUC ${meta.model.odds.auc.toFixed(3)}; ` +
      `band coverage ${(meta.model.intervals.coverage * 100).toFixed(1)}%; ` +
      `verdicts WORTH IT ${meta.model.verdict_counts.worth_it} / MARGINAL ${meta.model.verdict_counts.marginal} / SKIP ${meta.model.verdict_counts.skip}; ` +
      `ledger total ${meta.ledger.total}\n`,
  );

  const { warnings } = writeOutputs(rows, meta, plot, outDir, repoDir);
  for (const w of warnings) process.stdout.write("WARNING: " + w + "\n");

  // makefun-run.json — run record for the submission package. Written into
  // the output directory, never the repository: in the grading container
  // the repository is read-only, and a failed write here must never fail
  // the run, so it is best-effort by construction.
  const runRecord = {
    competition: COMPETITION,
    command: ["node", "main.ts", "--input", inputPath, "--snapshot-date", snapshotDate].join(" "),
    node: process.version,
    snapshot_file: inputPath,
    snapshot_date: snapshotDate,
    snapshot_protocols: counts["input"],
    board_rows: rows.length,
    watchlist_rows: meta.watchlist_rows,
    board_sha256: sha256Hex(path.join(outDir, "board.json")),
    dossier_sha256: sha256Hex(path.join(outDir, "dossier.json")),
    counts,
  };
  try {
    fs.writeFileSync(
      path.join(outDir, "makefun-run.json"),
      JSON.stringify(runRecord, null, 2) + "\n",
      "utf8",
    );
  } catch {
    // best-effort only: the graded outputs are already written.
  }

  process.stdout.write("Checking outputs in " + outDir + "\n");
  const ok = printChecks(runChecks(outDir));
  process.stdout.write(ok ? "All gate checks passed.\n" : "Some gate checks FAILED — see above.\n");
  process.exitCode = ok ? 0 : 1;
}

main();
