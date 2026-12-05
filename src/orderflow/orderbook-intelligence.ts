import axios from "axios";
import { BINANCE_API, FUTURES_API_VERSION } from "../binance-client";
import { appendFile, mkdir, readFile } from "node:fs/promises";
import {
  moduleHeader,
  table,
  bold,
  changeColored,
  ratioColored
} from "../ui/theme";

const API = BINANCE_API;
const COORDINATION_FILE = "data/snapshots/candidate-coordination.jsonl";
const OUTPUT_FILE = "data/snapshots/orderbook-intelligence.jsonl";

const MAX_CANDIDATES = 20;
const CONCURRENCY = 4;
const DEPTH_LIMIT = 100;
const MAX_SNAPSHOT_AGE_MS = 15 * 60 * 1000;

type CoordinatorCandidate = {
  symbol: string;
  ratio: number;
  currentVolume: number;
  averageVolume: number;
  priceChange: number;
  quoteVolume24h: number;
  trades24h: number;
  score: number;
  tier: string;
};

type CoordinationSnapshot = {
  version: string;
  generatedAt: number;
  serverTime: number;
  radarSnapshotTime: number;
  radarSnapshotAgeMs: number;
  candleOpenTime: number;
  candleCloseTime: number;
  universe: number;
  candidateCount: number;
  candidates: CoordinatorCandidate[];
};

type Level = {
  price: number;
  quantity: number;
  notional: number;
};

function numberValue(value: unknown): number {
  const result = Number(value);
  return Number.isFinite(result) ? result : 0;
}

function parseLevels(raw: string[][]): Level[] {
  return raw
    .map(([priceRaw, quantityRaw]) => {
      const price = numberValue(priceRaw);
      const quantity = numberValue(quantityRaw);

      return {
        price,
        quantity,
        notional: price * quantity
      };
    })
    .filter(level =>
      level.price > 0 &&
      level.quantity > 0 &&
      Number.isFinite(level.notional)
    );
}

function depthWithin(
  levels: Level[],
  midPrice: number,
  distance: number,
  side: "bid" | "ask"
): number {
  return levels
    .filter(level => {
      const deviation = Math.abs(level.price - midPrice) / midPrice;

      return side === "bid"
        ? level.price <= midPrice && deviation <= distance
        : level.price >= midPrice && deviation <= distance;
    })
    .reduce((sum, level) => sum + level.notional, 0);
}

function liquidityLabel(volume24h: number): string {
  if (volume24h < 100_000) return "VERY THIN";
  if (volume24h < 500_000) return "THIN";
  if (volume24h < 2_000_000) return "MODERATE";
  return "HIGHER LIQUIDITY";
}

async function getServerTime(): Promise<number> {
  const response = await axios.get(`${API}${FUTURES_API_VERSION}/time`, {
    timeout: 15000
  });

  const serverTime = numberValue(response.data?.serverTime);

  if (serverTime <= 0) {
    throw new Error("Invalid Binance server time");
  }

  return serverTime;
}

async function loadCoordination(): Promise<CoordinationSnapshot> {
  const raw = await readFile(COORDINATION_FILE, "utf8");
  const lines = raw.trim().split("\n");

  if (!lines.length || !lines[0]) {
    throw new Error("Candidate Coordinator snapshot kosong");
  }

  const snapshot = JSON.parse(lines[lines.length - 1]);

  if (
    snapshot.version !== "CANDIDATE_COORDINATION_V1" ||
    !Number.isFinite(snapshot.generatedAt) ||
    !Number.isFinite(snapshot.serverTime) ||
    !Number.isFinite(snapshot.radarSnapshotTime) ||
    !Number.isFinite(snapshot.radarSnapshotAgeMs) ||
    !Number.isFinite(snapshot.candleOpenTime) ||
    !Number.isFinite(snapshot.candleCloseTime) ||
    !Number.isInteger(snapshot.candidateCount) ||
    !Array.isArray(snapshot.candidates)
  ) {
    throw new Error("Invalid Candidate Coordinator snapshot");
  }

  if (
    snapshot.candleOpenTime % 300000 !== 0 ||
    snapshot.candleCloseTime !== snapshot.candleOpenTime + 300000 - 1
  ) {
    throw new Error("Invalid Coordinator candle boundaries");
  }

  if (
    snapshot.candidateCount < 1 ||
    snapshot.candidateCount > MAX_CANDIDATES ||
    snapshot.candidates.length !== snapshot.candidateCount
  ) {
    throw new Error("Invalid Coordinator candidate count");
  }

  const symbols = new Set<string>();

  for (const candidate of snapshot.candidates) {
    if (
      typeof candidate.symbol !== "string" ||
      !candidate.symbol.endsWith("USDT") ||
      symbols.has(candidate.symbol) ||
      ![
        candidate.ratio,
        candidate.currentVolume,
        candidate.averageVolume,
        candidate.priceChange,
        candidate.quoteVolume24h,
        candidate.trades24h,
        candidate.score
      ].every(Number.isFinite) ||
      typeof candidate.tier !== "string"
    ) {
      throw new Error("Invalid Coordinator candidate data");
    }

    symbols.add(candidate.symbol);
  }

  return snapshot as CoordinationSnapshot;
}

async function fetchOrderBook(symbol: string) {
  const response = await axios.get(`${API}${FUTURES_API_VERSION}/depth`, {
    params: {
      symbol,
      limit: DEPTH_LIMIT
    },
    timeout: 15000
  });

  const bids = parseLevels(response.data?.bids ?? []);
  const asks = parseLevels(response.data?.asks ?? []);

  if (bids.length === 0 || asks.length === 0) {
    throw new Error("Empty order book");
  }

  bids.sort((a, b) => b.price - a.price);
  asks.sort((a, b) => a.price - b.price);

  const bestBid = bids[0].price;
  const bestAsk = asks[0].price;

  if (bestAsk <= bestBid) {
    throw new Error("Invalid or crossed order book");
  }

  const midPrice = (bestBid + bestAsk) / 2;
  const spread = bestAsk - bestBid;
  const spreadBps = (spread / midPrice) * 10000;

  const bid05 = depthWithin(bids, midPrice, 0.005, "bid");
  const ask05 = depthWithin(asks, midPrice, 0.005, "ask");

  const bid1 = depthWithin(bids, midPrice, 0.01, "bid");
  const ask1 = depthWithin(asks, midPrice, 0.01, "ask");

  const bid2 = depthWithin(bids, midPrice, 0.02, "bid");
  const ask2 = depthWithin(asks, midPrice, 0.02, "ask");

  const total1 = bid1 + ask1;
  const imbalance1 = total1 > 0
    ? ((bid1 - ask1) / total1) * 100
    : null;

  return {
    symbol,
    bestBid,
    bestAsk,
    midPrice,
    spread,
    spreadBps,
    bidDepth05: bid05,
    askDepth05: ask05,
    bidDepth1: bid1,
    askDepth1: ask1,
    bidDepth2: bid2,
    askDepth2: ask2,
    imbalance1,
    bidLevels: bids.length,
    askLevels: asks.length,
    status: "SNAPSHOT ONLY"
  };
}

async function main() {
  console.log("\n" + moduleHeader(
    "GOATX ORDER BOOK INTELLIGENCE V1",
    "Candidate Coordinator V1 · Futures order book depth"
  ));

  try {
    const snapshot = await loadCoordination();
  const serverTime = await getServerTime();

  const coordinatorAge = serverTime - snapshot.generatedAt;
  const radarAge = serverTime - snapshot.radarSnapshotTime;

  if (
    coordinatorAge < 0 ||
    coordinatorAge > MAX_SNAPSHOT_AGE_MS
  ) {
    throw new Error(
      `Coordinator snapshot stale or invalid: ${Math.round(coordinatorAge / 1000)} sec`
    );
  }

  if (
    radarAge < 0 ||
    radarAge > MAX_SNAPSHOT_AGE_MS
  ) {
    throw new Error(
      `Underlying Radar snapshot stale or invalid: ${Math.round(radarAge / 1000)} sec`
    );
  }

  if (snapshot.candleCloseTime >= serverTime) {
    throw new Error("Coordinator candle has not fully closed");
  }

  const candidates = snapshot.candidates;

  console.log("Candidate source: Candidate Coordinator V1");
  console.log("Coordinator age:", Math.round(coordinatorAge / 1000), "sec");
  console.log("Radar snapshot age:", Math.round(radarAge / 1000), "sec");
  console.log("Radar universe:", snapshot.universe);
  console.log("Candidates:", candidates.length);
  console.log("Candle:", new Date(snapshot.candleOpenTime).toISOString());
  console.log("Depth limit:", DEPTH_LIMIT);
  console.log("Concurrency:", CONCURRENCY);

  const results: any[] = [];
    const failed: { symbol: string; reason: string }[] = [];

    for (
      let i = 0;
      i < candidates.length;
      i += CONCURRENCY
    ) {
      const batch = candidates.slice(i, i + CONCURRENCY);

      const settled = await Promise.allSettled(
        batch.map(candidate => fetchOrderBook(candidate.symbol))
      );

      settled.forEach((result, index) => {
        const candidate = batch[index];

        if (result.status === "fulfilled") {
          results.push({
            ...candidate,
            ...result.value,
            liquidity: liquidityLabel(candidate.quoteVolume24h)
          });
        } else {
          failed.push({
            symbol: candidate.symbol,
            reason: String(result.reason?.message ?? result.reason)
          });
        }
      });

      console.log(
        `Progress: ${Math.min(i + batch.length, candidates.length)}/${candidates.length}`
      );
    }

    results.sort((a, b) =>
      Math.abs(b.imbalance1 ?? 0) - Math.abs(a.imbalance1 ?? 0)
    );

    const output = {
      version: "ORDERBOOK_V1",
      candidateSource: "CANDIDATE_COORDINATION_V1",
      capturedAt: serverTime,
      coordinatorSnapshotTime: snapshot.generatedAt,
      coordinatorAgeMs: coordinatorAge,
      radarSnapshotTime: snapshot.radarSnapshotTime,
      radarSnapshotAgeMs: radarAge,
      radarCandleOpenTime: snapshot.candleOpenTime,
      radarCandleCloseTime: snapshot.candleCloseTime,
      universe: snapshot.universe,
      candidates: candidates.length,
      analyzed: results.length,
      failed: failed.length,
      depthLimit: DEPTH_LIMIT,
      results,
      failures: failed
    };

    await mkdir("data/snapshots", { recursive: true });
    await appendFile(
      OUTPUT_FILE,
      JSON.stringify(output) + "\n",
      "utf8"
    );

    console.log("\n===== ORDER BOOK SUMMARY =====");
    console.log("Analyzed:", results.length);
    console.log("Failed:", failed.length);
    console.log("Saved:", OUTPUT_FILE);

    if (results.length) {
      console.log("\n" + bold("TOP ORDER BOOK IMBALANCE"));
      console.log(table({
        columns: [
          { header: "#", align: "right" },
          { header: "SYMBOL" },
          { header: "SPREAD", align: "right" },
          { header: "IMBALANCE ±1%", align: "right" },
          { header: "BID ±1%", align: "right" },
          { header: "ASK ±1%", align: "right" },
          { header: "LIQUIDITY" },
          { header: "RADAR", align: "right" },
          { header: "TIER" }
        ],
        rows: results.slice(0, 15).map((item, index) => [
          String(index + 1).padStart(2, "0"),
          item.symbol,
          item.spreadBps.toFixed(2) + " bps",
          item.imbalance1 === null
            ? "UNKNOWN"
            : changeColored(item.imbalance1.toFixed(2) + "%", item.imbalance1),
          "$" + item.bidDepth1.toFixed(0),
          "$" + item.askDepth1.toFixed(0),
          item.liquidity,
          ratioColored(item.ratio.toFixed(2) + "x", item.ratio),
          item.tier
        ])
      }));
    }

    console.log("\nStatus: ORDER BOOK OBSERVATION — NOT A TRADE SIGNAL");

  } catch (error: any) {
    console.error(
      "ORDER BOOK FAILED:",
      error.response?.data?.msg ?? error.message
    );
  }
}

main();
