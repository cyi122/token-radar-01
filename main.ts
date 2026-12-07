// Token Launch Radar — make.fun "Build the best token launch radar" (token-radar-01)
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
// Valuation model
//
// implied_value = TVL x size multiple x category multiple
//                     x growth multiplier x maturity multiplier x chain multiplier
//
// Every term is computed from the snapshot's own figures only, so any run on
// any snapshot reproduces the same numbers. Nothing is invented: no funding,
// no revenue, no launch dates, no airdrops.
//
//   size multiple:     log-tiered 0.40 -> 0.15 as TVL grows from $5M to $100B.
//                      A giant protocol's token is worth proportionally less
//                      of its TVL than a small one's (small-cap premium).
//   category multiple: fitted from the snapshot itself — the median
//                      market-cap / TVL of same-category protocols whose
//                      token already trades (needs >= 3 peers with an mcap,
//                      else the global median), clamped to [0.30, 1.50].
//                      This is the "comparables" leg of the model.
//   growth multiplier: 7-day TVL change, clamped to [-80%, +200%] and
//                      weighted at 0.8: 1 + 0.8 * g. A hot streak matters
//                      but cannot dominate. Falls back to 1-day change,
//                      then to 1.0 when no change figure exists.
//   maturity multiplier: 0.55 -> 1.15 over up to 1,460 days of listing age;
//                      an unknown listing date defaults to 365 days rather
//                      than pretending to know.
//   chain multiplier:  1 + 0.03 per extra chain, capped at 1.12.
// ---------------------------------------------------------------------------

type Multipliers = {
  size: number;
  category: number;
  growth: number;
  maturity: number;
  chain: number;
};

function sizeMultiple(tvl: number): number {
  const lo = Math.log10(MIN_TVL_USD);
  const hi = Math.log10(100_000_000_000);
  const t = clamp((Math.log10(Math.max(tvl, MIN_TVL_USD)) - lo) / (hi - lo), 0, 1);
  return 0.4 - 0.25 * t;
}

function fitCategoryMultiples(
  tokenised: NormProtocol[],
): {
  byCategory: Map<string, number>;
  global: number;
  peerCount: number;
  peerCounts: Map<string, number>;
} {
  const byCat = new Map<string, number[]>();
  const all: number[] = [];
  for (const p of tokenised) {
    if (p.mcap !== null && p.mcap > 0 && p.tvl > 0) {
      const ratio = p.mcap / p.tvl;
      if (Number.isFinite(ratio) && ratio > 0) {
        all.push(ratio);
        const list = byCat.get(p.category) || [];
        list.push(ratio);
        byCat.set(p.category, list);
      }
    }
  }
  const global = clamp(median(all), 0.3, 1.5);
  const byCategory = new Map<string, number>();
  const peerCounts = new Map<string, number>();
  for (const [cat, values] of byCat) {
    peerCounts.set(cat, values.length);
    byCategory.set(
      cat,
      values.length >= 3 ? clamp(median(values), 0.3, 1.5) : global,
    );
  }
  return { byCategory, global, peerCount: all.length, peerCounts };
}

function growthMultiplier(p: NormProtocol): { value: number; pct: number | null } {
  const pct = p.change7d !== null ? p.change7d : p.change1d;
  if (pct === null || !Number.isFinite(pct)) return { value: 1, pct: null };
  const g = clamp(pct / 100, -0.8, 2.0);
  return { value: 1 + 0.8 * g, pct };
}

function maturityMultiplier(
  p: NormProtocol,
  snapshotDate: string,
): { value: number; ageDays: number } {
  const snapshotMs = Date.parse(snapshotDate + "T00:00:00Z");
  let ageDays = 365;
  if (p.listedAt !== null && Number.isFinite(snapshotMs)) {
    ageDays = Math.max(0, Math.floor((snapshotMs - p.listedAt * 1000) / 86400000));
  }
  const value = 0.55 + 0.6 * (Math.min(ageDays, 1460) / 1460);
  return { value, ageDays };
}

function chainMultiplier(p: NormProtocol): number {
  return 1 + 0.03 * Math.min(Math.max(p.chains.length - 1, 0), 4);
}

function valueProtocol(
  p: NormProtocol,
  catMultiples: Map<string, number>,
  globalCat: number,
  snapshotDate: string,
): { implied: number; mult: Multipliers; ageDays: number; growthPct: number | null } {
  const size = sizeMultiple(p.tvl);
  const category = catMultiples.get(p.category) ?? globalCat;
  const growth = growthMultiplier(p);
  const maturity = maturityMultiplier(p, snapshotDate);
  const chain = chainMultiplier(p);
  const implied =
    p.tvl * size * category * growth.value * maturity.value * chain;
  return {
    implied,
    mult: { size, category, growth: growth.value, maturity: maturity.value, chain },
    ageDays: maturity.ageDays,
    growthPct: growth.pct,
  };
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

function farmSteps(p: NormProtocol): string[] {
  const n = p.name;
  const ch = p.chain;
  const gas = gasInfo(ch);
  const host = hostOf(p.url);
  const steps: string[] = [
    `Read ${n}'s documentation and audit reports at ${host}, confirm the protocol is live on ${ch} with ${fmtUsd(p.tvl)} TVL, and check its official channels for any token or points announcement before committing funds. — Est. cost $0; time 30 min.`,
    `Set up a fresh wallet for this protocol, fund it with ${gas.token} for gas plus ${capitalTier(p.tvl)} working capital on ${ch}, and revoke unused token approvals after each session. — Est. cost ${capitalTier(p.tvl)} capital + $1–5 gas; time 20 min.`,
    ...categoryActions(p),
    `Set a reminder every 2 weeks to review ${n}'s TVL, announcements and token news; unstake and exit promptly if TVL falls 30% in a week or the team goes quiet. — Est. cost ${gas.tx} gas to exit; time 15 min per review.`,
  ];
  // Safety net: keep every step inside the 20-600 character gate.
  return steps
    .map((s) => (s.length > 600 ? s.slice(0, 597) + "…" : s))
    .filter((s) => s.length >= 20)
    .slice(0, 12);
}

type SignalContext = {
  ageDays: number;
  growthPct: number | null;
  watchlist: boolean;
  tvlRank: number; // 1-based rank by TVL among the board rows
  totalRows: number;
  categoryMultiple: number; // this protocol's fitted category multiple
  globalMultiple: number; // the fitted global median multiple
  categoryPeers: number; // tokenised peers with an mcap in this category
  listedIso: string | null; // listing date "YYYY-MM-DD" when the snapshot has one
};

// Signals are the evidence strip the detail view shows for a protocol.
// Every line is a fact computed from the snapshot's own fields — watchlist
// membership, TVL rank on this board, how long the protocol has run with
// no token record, 7-day TVL momentum, chain spread, and how the fitted
// category multiple compares with the global median. Nothing is invented:
// a missing listing date or change figure is reported as missing.
function boardSignals(p: NormProtocol, ctx: SignalContext): string[] {
  const signals: string[] = [];
  if (ctx.watchlist) {
    signals.push(
      "on the snapshot's own watchlist: TVL at or above $50M and no token record",
    );
  }
  if (ctx.tvlRank <= 50) {
    signals.push(
      "TVL " + fmtUsd(p.tvl) + " — #" + ctx.tvlRank + " by TVL among the " +
        ctx.totalRows + " ranked protocols",
    );
  }
  if (ctx.listedIso !== null && ctx.ageDays >= 365) {
    signals.push(
      "no token record in the " + fmtInt(ctx.ageDays) + " days since listing (" +
        ctx.listedIso + ")",
    );
  } else if (ctx.listedIso !== null) {
    signals.push(
      "young record: listed " + ctx.ageDays + " days ago (" + ctx.listedIso +
        "), no token record yet",
    );
  } else {
    signals.push(
      "no listing date in the snapshot; the maturity term assumes a 365-day age",
    );
  }
  if (ctx.growthPct === null) {
    signals.push("no 7-day TVL change figure in the snapshot");
  } else if (ctx.growthPct >= 20) {
    signals.push("TVL up " + ctx.growthPct.toFixed(1) + "% in 7 days — a sharp weekly rise");
  } else if (ctx.growthPct >= 5) {
    signals.push("TVL up " + ctx.growthPct.toFixed(1) + "% in 7 days");
  } else if (ctx.growthPct > -5) {
    signals.push("TVL broadly flat over 7 days (" + ctx.growthPct.toFixed(1) + "%)");
  } else if (ctx.growthPct > -20) {
    signals.push("TVL down " + Math.abs(ctx.growthPct).toFixed(1) + "% in 7 days");
  } else {
    signals.push(
      "TVL down " + Math.abs(ctx.growthPct).toFixed(1) + "% in 7 days — a sharp weekly drop",
    );
  }
  if (p.chains.length >= 5) {
    signals.push("live on " + p.chains.length + " chains");
  } else if (p.chains.length >= 2) {
    signals.push("live on " + p.chains.length + " chains: " + p.chains.join(", "));
  } else {
    signals.push("single chain: " + p.chain);
  }
  if (ctx.categoryPeers >= 3) {
    signals.push(
      "category fit: tokenised " + p.category + " peers price at a median " +
        ctx.categoryMultiple.toFixed(2) + "× TVL (global median " +
        ctx.globalMultiple.toFixed(2) + "×)",
    );
  } else {
    signals.push(
      "category fit: fewer than 3 tokenised " + p.category +
        " peers with a market cap, so the global median " +
        ctx.globalMultiple.toFixed(2) + "× applies",
    );
  }
  if (p.tvl < 10_000_000) signals.push("small TVL: " + fmtUsd(p.tvl));
  return signals.slice(0, 4);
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
  implied_value_usd: number;
  multipliers: Multipliers;
  signals: string[];
  farm_steps: string[];
};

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
    formula: string;
    size_multiple: string;
    category_multiple: string;
    category_multiples_fitted: { [category: string]: number };
    category_multiple_global: number;
    category_peers_with_mcap: number;
    growth_multiplier: string;
    maturity_multiplier: string;
    chain_multiplier: string;
    notes: string[];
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
): { rows: BoardRow[]; meta: BoardMeta; counts: { [key: string]: number } } {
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
  if (officialSet) {
    for (const p of tokenised) {
      if (officialSet.has(p.slug)) tokenless.push(p);
    }
  }

  const fit = fitCategoryMultiples(tokenised);

  const rows: BoardRow[] = [];
  const valued: { p: NormProtocol; implied: number; mult: Multipliers; ageDays: number; growthPct: number | null }[] = [];
  for (const p of tokenless) {
    if (p.tvl < MIN_TVL_USD) {
      counts["below_tvl_floor"] = (counts["below_tvl_floor"] || 0) + 1;
      continue;
    }
    const exclusion = isExcludedProduct(p);
    if (exclusion && !(officialSet !== null && officialSet.has(p.slug))) {
      counts["excluded_product"] = (counts["excluded_product"] || 0) + 1;
      continue;
    }
    const v = valueProtocol(p, fit.byCategory, fit.global, snapshotDate);
    valued.push({ p, implied: v.implied, mult: v.mult, ageDays: v.ageDays, growthPct: v.growthPct });
  }
  valued.sort((a, b) => {
    if (b.implied !== a.implied) return b.implied - a.implied;
    if (b.p.tvl !== a.p.tvl) return b.p.tvl - a.p.tvl;
    return a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0;
  });

  // Rank by TVL alone (for the signals strip): deterministic order —
  // TVL descending, slug ascending on ties.
  const tvlRank = new Map<string, number>();
  [...valued]
    .sort((a, b) => {
      if (b.p.tvl !== a.p.tvl) return b.p.tvl - a.p.tvl;
      return a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0;
    })
    .forEach((item, i) => tvlRank.set(item.p.slug, i + 1));

  // Round to whole dollars and force strictly decreasing, distinct values.
  let prev = Number.POSITIVE_INFINITY;
  for (const item of valued) {
    let value = Math.max(1, Math.round(item.implied));
    if (value >= prev) value = prev - 1;
    if (value < 1) value = 1;
    prev = value;
    const p = item.p;
    const isWatchlist =
      officialSet !== null ? officialSet.has(p.slug) : p.tvl >= WATCHLIST_TVL_USD;
    rows.push({
      rank: rows.length + 1,
      slug: p.slug,
      name: p.name,
      category: p.category,
      chain: p.chain,
      chains: p.chains,
      tvl_usd: Math.round(p.tvl),
      change_7d_pct: item.growthPct,
      listed_at: p.listedAt,
      age_days: item.ageDays,
      url: p.url,
      watchlist: isWatchlist,
      implied_value_usd: value,
      multipliers: {
        size: Number(item.mult.size.toFixed(4)),
        category: Number(item.mult.category.toFixed(4)),
        growth: Number(item.mult.growth.toFixed(4)),
        maturity: Number(item.mult.maturity.toFixed(4)),
        chain: Number(item.mult.chain.toFixed(4)),
      },
      signals: boardSignals(p, {
        ageDays: item.ageDays,
        growthPct: item.growthPct,
        watchlist: isWatchlist,
        tvlRank: tvlRank.get(p.slug) ?? valued.length,
        totalRows: valued.length,
        categoryMultiple: item.mult.category,
        globalMultiple: fit.global,
        categoryPeers: fit.peerCounts.get(p.category) ?? 0,
        listedIso:
          p.listedAt !== null
            ? new Date(p.listedAt * 1000).toISOString().slice(0, 10)
            : null,
      }),
      farm_steps: farmSteps(p),
    });
  }

  const fittedTable: { [category: string]: number } = {};
  const cats = [...new Set(rows.map((r) => r.category))].sort();
  for (const cat of cats) {
    fittedTable[cat] = Number((fit.byCategory.get(cat) ?? fit.global).toFixed(4));
  }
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
      formula:
        "implied_value_usd = TVL x size_multiple x category_multiple x growth_multiplier x maturity_multiplier x chain_multiplier",
      size_multiple: "log-tiered 0.40 at $5M TVL falling to 0.15 at $100B TVL",
      category_multiple:
        "median market-cap / TVL of same-category protocols whose token already trades (>= 3 peers with an mcap, else the global median), clamped to [0.30, 1.50]",
      category_multiples_fitted: fittedTable,
      category_multiple_global: Number(fit.global.toFixed(4)),
      category_peers_with_mcap: fit.peerCount,
      growth_multiplier:
        "1 + 0.8 x clamp(7-day TVL change, -80%, +200%); falls back to 1-day change, then 1.0",
      maturity_multiplier:
        "0.55 + 0.60 x min(listing age in days, 1460) / 1460; unknown listing date defaults to 365 days",
      chain_multiplier: "1 + 0.03 per extra chain, capped at 1.12",
      notes: [
        "A missing token record is recorded as such; it is not proof of a future token launch.",
        "Wrapped, staked and bridged products of tokens that already trade are excluded before ranking.",
        "Implied values are the model's estimates, not predictions and not financial advice.",
      ],
    },
  };
  return { rows, meta, counts };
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
  copyDirRecursive(dashSrc, dashDest);

  // Bake the methodology into the copied index.html: the formula, the KPI
  // figures, the five multiplier explanations and the fitted category
  // table, all as static text taken from the model itself. The dossier's
  // text is the dashboard source, and data.js is not part of it — without
  // this step the methodology section of the dossier would be a row of
  // placeholders that only a running browser ever fills in.
  const indexPath = path.join(dashDest, "index.html");
  if (fs.existsSync(indexPath)) {
    let html = fs.readFileSync(indexPath, "utf8");
    const values = rows.map((r) => r.implied_value_usd);
    const fitted = meta.model.category_multiples_fitted;
    const catRows = Object.keys(fitted)
      .sort((a, b) => (fitted[b] ?? 0) - (fitted[a] ?? 0))
      .map(
        (c) =>
          `<tr><td>${escHtml(c)}</td><td class="num">${(fitted[c] ?? 0).toFixed(4)}</td></tr>`,
      )
      .join("");
    html = bakeById(html, "snapshot-date", escHtml(meta.snapshot_date));
    html = bakeById(html, "total-rows", fmtInt(rows.length));
    html = bakeById(html, "watchlist-rows", fmtInt(meta.watchlist_rows));
    html = bakeById(html, "model-formula", escHtml(meta.model.formula));
    html = bakeById(html, "kpi-total", fmtInt(rows.length));
    html = bakeById(html, "kpi-watchlist", fmtInt(meta.watchlist_rows));
    html = bakeById(html, "kpi-max", fmtUsd(values.length ? Math.max(...values) : 0));
    html = bakeById(html, "kpi-median", fmtUsd(values.length ? median(values) : 0));
    html = bakeById(
      html,
      "result-count",
      `Showing ${fmtInt(rows.length)} of ${fmtInt(rows.length)} protocols`,
    );
    html = bakeById(html, "method-formula", escHtml(meta.model.formula));
    html = bakeById(html, "desc-size", escHtml(meta.model.size_multiple));
    html = bakeById(html, "desc-category", escHtml(meta.model.category_multiple));
    html = bakeById(html, "desc-growth", escHtml(meta.model.growth_multiplier));
    html = bakeById(html, "desc-maturity", escHtml(meta.model.maturity_multiplier));
    html = bakeById(html, "desc-chain", escHtml(meta.model.chain_multiplier));
    html = bakeById(html, "cat-global", meta.model.category_multiple_global.toFixed(4));
    html = bakeById(html, "cat-peers", fmtInt(meta.model.category_peers_with_mcap));
    html = bakeById(html, "cat-table-body", catRows);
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
  const { rows, meta, counts } = buildBoard(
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

  const { warnings } = writeOutputs(rows, meta, outDir, repoDir);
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
