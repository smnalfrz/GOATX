
import axios from "axios";
import { BINANCE_API, FUTURES_API_VERSION } from "../binance-client";
import { appendFile, mkdir, readFile } from "node:fs/promises";
import {
  accent,
  bold,
  dim,
  green,
  moduleHeader,
  muted,
  ratioColored,
  table,
  yellow,
} from "../ui/theme";

const API = BINANCE_API;

const RADAR_FILE = "data/snapshots/volume-radar.jsonl";
const OUTPUT_FILE = "data/snapshots/candidate-coordination.jsonl";

const WINDOW_MS = 5 * 60 * 1000;
const MAX_SNAPSHOT_AGE_MS = 15 * 60 * 1000;

const MAX_CANDIDATES = 20;
const STANDARD_SLOTS = 15;
const LOW_LIQUIDITY_SLOTS = 5;

type RadarCandidate = {
  symbol: string;
  ratio: number;
  currentVolume: number;
  averageVolume: number;
  priceChange: number;
  quoteVolume24h: number;
  trades24h: number;
};

type RankedCandidate = RadarCandidate & {
  score: number;
  tier: string;
};

type RadarSnapshot = {
  version: string;
  serverTime: number;
  candleOpenTime: number;
  candleCloseTime: number;
  universe: number;
  analyzed: number;
  results: RadarCandidate[];
};

async function getServerTime(): Promise<number> {
  const response = await axios.get(
    `${API}${FUTURES_API_VERSION}/time`,
    { timeout: 15000 }
  );

  const serverTime = Number(response.data.serverTime);

  if (!Number.isFinite(serverTime)) {
    throw new Error("Invalid Binance server time");
  }

  return serverTime;
}

function percentileRanks(
  candidates: RadarCandidate[],
  getter: (item: RadarCandidate) => number
): Map<string, number> {
  const sorted = [...candidates].sort(
    (a, b) => getter(a) - getter(b)
  );

  const ranks = new Map<string, number>();

  if (sorted.length <= 1) {
    for (const item of sorted) {
      ranks.set(item.symbol, 50);
    }

    return ranks;
  }

  sorted.forEach((item, index) => {
    ranks.set(
      item.symbol,
      (index / (sorted.length - 1)) * 100
    );
  });

  return ranks;
}

function classifyTier(candidate: RadarCandidate): string {
  if (
    candidate.quoteVolume24h >= 500000 &&
    candidate.currentVolume >= 500 &&
    candidate.trades24h >= 1000
  ) {
    return "PRIORITY";
  }

  if (
    candidate.quoteVolume24h >= 100000 &&
    candidate.currentVolume >= 100 &&
    candidate.trades24h >= 300
  ) {
    return "SECONDARY";
  }

  return "LOW LIQUIDITY";
}

function rankCandidates(
  candidates: RadarCandidate[]
): RankedCandidate[] {
  const anomalyRanks = percentileRanks(
    candidates,
    x => Math.log1p(Math.max(0, x.ratio))
  );

  const volumeRanks = percentileRanks(
    candidates,
    x => Math.log1p(Math.max(0, x.currentVolume))
  );

  const tradeRanks = percentileRanks(
    candidates,
    x => Math.log1p(Math.max(0, x.trades24h))
  );

  const liquidityRanks = percentileRanks(
    candidates,
    x => Math.log1p(Math.max(0, x.quoteVolume24h))
  );

  const ranked = candidates.map(candidate => {
    const score =
      (anomalyRanks.get(candidate.symbol) ?? 0) * 0.35 +
      (volumeRanks.get(candidate.symbol) ?? 0) * 0.25 +
      (tradeRanks.get(candidate.symbol) ?? 0) * 0.20 +
      (liquidityRanks.get(candidate.symbol) ?? 0) * 0.20;

    return {
      ...candidate,
      score,
      tier: classifyTier(candidate)
    };
  });

  ranked.sort(
    (a, b) => b.score - a.score
  );

  const selected = ranked.slice(0, STANDARD_SLOTS);

  const selectedSymbols = new Set(
    selected.map(item => item.symbol)
  );

  const lowLiquidity = ranked
    .filter(item =>
      item.tier === "LOW LIQUIDITY" &&
      !selectedSymbols.has(item.symbol)
    )
    .sort((a, b) => {
      const anomalyDiff = b.ratio - a.ratio;

      if (anomalyDiff !== 0) {
        return anomalyDiff;
      }

      return b.currentVolume - a.currentVolume;
    })
    .slice(0, LOW_LIQUIDITY_SLOTS);

  for (const item of lowLiquidity) {
    if (selected.length >= MAX_CANDIDATES) break;

    selected.push(item);
    selectedSymbols.add(item.symbol);
  }

  if (selected.length < MAX_CANDIDATES) {
    for (const item of ranked) {
      if (selected.length >= MAX_CANDIDATES) break;

      if (!selectedSymbols.has(item.symbol)) {
        selected.push(item);
        selectedSymbols.add(item.symbol);
      }
    }
  }

  return selected
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_CANDIDATES);
}

async function loadRadar(): Promise<{
  snapshot: RadarSnapshot;
  serverTime: number;
  snapshotAge: number;
}> {
  const raw = await readFile(RADAR_FILE, "utf8");
  const lines = raw.trim().split("\n");
  const lastLine = lines[lines.length - 1];

  if (!lastLine) {
    throw new Error("Radar snapshot is empty");
  }

  const snapshot = JSON.parse(lastLine) as RadarSnapshot;

  if (
    snapshot.version !== "V5" ||
    !Number.isFinite(snapshot.serverTime) ||
    !Number.isFinite(snapshot.candleOpenTime) ||
    !Number.isFinite(snapshot.candleCloseTime) ||
    !Number.isFinite(snapshot.universe) ||
    !Array.isArray(snapshot.results)
  ) {
    throw new Error("Invalid Radar V5 snapshot");
  }

  const serverTime = await getServerTime();

  const snapshotAge = serverTime - snapshot.serverTime;
  const candleAge = serverTime - snapshot.candleCloseTime;

  if (
    snapshotAge < 0 ||
    snapshotAge > MAX_SNAPSHOT_AGE_MS
  ) {
    throw new Error("Radar snapshot is stale or invalid");
  }

  if (
    snapshot.candleOpenTime % WINDOW_MS !== 0 ||
    snapshot.candleCloseTime !==
      snapshot.candleOpenTime + WINDOW_MS - 1
  ) {
    throw new Error("Invalid Radar candle boundaries");
  }

  if (
    snapshot.candleCloseTime >= serverTime ||
    candleAge < 0 ||
    candleAge > MAX_SNAPSHOT_AGE_MS
  ) {
    throw new Error("Radar candle is not valid or fully closed");
  }

  return {
    snapshot,
    serverTime,
    snapshotAge
  };
}

async function main() {
  console.log("\n" + moduleHeader("GOATX CANDIDATE COORDINATOR V1", "TRADE FLOW COMPOSITE V1 · RADAR V5 SNAPSHOT"));

  const loaded = await loadRadar();
  const snapshot = loaded.snapshot;

  const unique = new Map<string, RadarCandidate>();

  for (const item of snapshot.results) {
    if (
      typeof item.symbol !== "string" ||
      !item.symbol.endsWith("USDT") ||
      !Number.isFinite(item.ratio) ||
      !Number.isFinite(item.currentVolume) ||
      !Number.isFinite(item.averageVolume) ||
      !Number.isFinite(item.priceChange) ||
      !Number.isFinite(item.quoteVolume24h) ||
      !Number.isFinite(item.trades24h) ||
      item.ratio < 0 ||
      item.currentVolume < 0 ||
      item.averageVolume < 0 ||
      item.quoteVolume24h < 0 ||
      item.trades24h < 0
    ) {
      continue;
    }

    if (!unique.has(item.symbol)) {
      unique.set(item.symbol, item);
    }
  }

  const valid = Array.from(unique.values());

  if (valid.length === 0) {
    throw new Error("No valid Radar candidates");
  }

  const candidates = rankCandidates(valid);

  if (candidates.length === 0) {
    throw new Error("Candidate selection returned empty list");
  }

  const output = {
    version: "CANDIDATE_COORDINATION_V1",
    generatedAt: loaded.serverTime,
    serverTime: loaded.serverTime,
    radarSnapshotTime: snapshot.serverTime,
    radarSnapshotAgeMs: loaded.snapshotAge,
    candleOpenTime: snapshot.candleOpenTime,
    candleCloseTime: snapshot.candleCloseTime,
    universe: snapshot.universe,
    radarAnalyzed: snapshot.analyzed,
    validCandidates: valid.length,
    candidateCount: candidates.length,
    selectionMethod: "TRADE_FLOW_COMPOSITE_V1",
    weights: {
      anomaly: 0.35,
      currentVolume: 0.25,
      trades24h: 0.20,
      liquidity24h: 0.20
    },
    candidates
  };

  await mkdir("data/snapshots", { recursive: true });

  await appendFile(
    OUTPUT_FILE,
    JSON.stringify(output) + "\n",
    "utf8"
  );


  const priority = candidates.filter(x => x.tier === "PRIORITY").length;
  const secondary = candidates.filter(x => x.tier === "SECONDARY").length;
  const low = candidates.filter(x => x.tier === "LOW LIQUIDITY").length;

  console.log("");
  console.log(bold("  GOATX / CANDIDATE INTELLIGENCE"));
  console.log(dim("  ──────────────────────────────"));
  console.log("  UNIVERSE       " + snapshot.universe);
  console.log("  VALID PAIRS    " + valid.length);
  console.log("  SELECTED       " + candidates.length);
  console.log("");
  console.log(green("  PRIORITY    " + priority));
  console.log(yellow("  SECONDARY   " + secondary));
  console.log(muted("  LOW LIQUID  " + low));
  console.log(dim("  ──────────────────────────────"));
  console.log(bold("  SELECTED CANDIDATES"));

  if (!candidates.length) {
    console.log(muted("  No candidates found."));
  } else {
    console.log(
      table({
        columns: [
          { header: "#", align: "right" },
          { header: "SYMBOL" },
          { header: "SCORE", align: "right" },
          { header: "TIER" },
          { header: "RATIO", align: "right" },
        ],
        rows: candidates.map((item, index) => {
          const tierColored =
            item.tier === "PRIORITY" ? green(item.tier)
            : item.tier === "SECONDARY" ? yellow(item.tier)
            : muted(item.tier);

          return [
            String(index + 1).padStart(2, "0"),
            bold(item.symbol),
            accent(item.score.toFixed(2)),
            tierColored,
            ratioColored(item.ratio.toFixed(2) + "x", item.ratio),
          ];
        }),
      })
    );
  }

  console.log("");
  console.log(dim("  ──────────────────────────────"));
  console.log("  Candle: " + new Date(snapshot.candleOpenTime).toISOString());
  console.log(green("  STATUS: SUCCESS"));
  console.log("  Snapshot saved.");

}

main().catch(error => {
  console.error("\nCOORDINATOR FAILED:", error.message);
  process.exitCode = 1;
});
