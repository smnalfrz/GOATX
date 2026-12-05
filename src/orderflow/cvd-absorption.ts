
import axios from "axios";
import { BINANCE_API, FUTURES_API_VERSION } from "../binance-client";
import fs from "fs";
import path from "path";
import {
  moduleHeader,
  table,
  green,
  red,
  yellow,
  changeColored
} from "../ui/theme";

function classificationColored(classification: string): string {
  if (
    classification === "BUY_ABSORPTION_CANDIDATE" ||
    classification === "BUY_FLOW_WITH_PRICE"
  ) {
    return green(classification);
  }
  if (
    classification === "SELL_ABSORPTION_CANDIDATE" ||
    classification === "SELL_FLOW_WITH_PRICE"
  ) {
    return red(classification);
  }
  if (classification === "INSUFFICIENT_DATA") {
    return yellow(classification);
  }
  return classification;
}

const BASE_URL = BINANCE_API;
const SNAPSHOT_FILE = "data/snapshots/candidate-coordination.jsonl";
const OUTPUT_FILE = "data/snapshots/cvd-absorption.jsonl";

const MAX_CANDIDATES = 20;
const MAX_PAGES = 10;
const PAGE_LIMIT = 1000;
const MIN_TRADES = 20;

interface AggTrade {
  a: number;
  p: string;
  q: string;
  T: number;
  m: boolean;
}

interface CoordinationSnapshot {
  version: string;
  generatedAt: number;
  serverTime: number;
  radarSnapshotTime: number;
  radarSnapshotAgeMs: number;
  candleOpenTime: number;
  candleCloseTime: number;
  candidateCount: number;
  candidates: Array<{
    symbol: string;
    ratio: number;
    currentVolume: number;
    averageVolume: number;
    priceChange: number;
    quoteVolume24h: number;
    trades24h: number;
    score: number;
    tier: string;
  }>;
}

interface CVDResult {
  symbol: string;
  trades: number;
  buyTrades: number;
  sellTrades: number;
  buyQuote: number;
  sellQuote: number;
  totalQuote: number;
  cvd: number;
  deltaPercent: number;
  firstPrice: number;
  lastPrice: number;
  priceChangePercent: number;
  classification: string;
  complete: boolean;
}

const sleep = (ms: number) =>
  new Promise(resolve => setTimeout(resolve, ms));

async function getServerTime(): Promise<number> {
  const response = await axios.get(
    `${BASE_URL}${FUTURES_API_VERSION}/time`,
    { timeout: 10000 }
  );

  return Number(response.data.serverTime);
}

function loadCoordination(): CoordinationSnapshot {
  if (!fs.existsSync(SNAPSHOT_FILE)) {
    throw new Error("Candidate Coordinator snapshot tidak ditemukan");
  }

  const lines = fs.readFileSync(SNAPSHOT_FILE, "utf8")
    .trim()
    .split("\n");

  if (!lines.length || !lines[0]) {
    throw new Error("Candidate Coordinator snapshot kosong");
  }

  const snapshot = JSON.parse(
    lines[lines.length - 1]
  ) as CoordinationSnapshot;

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
    throw new Error("Format Candidate Coordinator tidak valid");
  }

  if (
    snapshot.candleOpenTime % 300000 !== 0 ||
    snapshot.candleCloseTime !== snapshot.candleOpenTime + 300000 - 1
  ) {
    throw new Error("Timestamp candle Coordinator tidak valid");
  }

  if (
    snapshot.candidateCount < 1 ||
    snapshot.candidateCount > MAX_CANDIDATES ||
    snapshot.candidates.length !== snapshot.candidateCount
  ) {
    throw new Error("Jumlah kandidat Coordinator tidak valid");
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
      throw new Error("Data kandidat Coordinator tidak valid");
    }

    symbols.add(candidate.symbol);
  }

  return snapshot;
}

async function fetchAggTrades(
  symbol: string,
  startTime: number,
  endTime: number
): Promise<{
  trades: AggTrade[];
  complete: boolean;
}> {
  const all: AggTrade[] = [];
  let fromId: number | undefined;
  let complete = false;

  for (let page = 0; page < MAX_PAGES; page++) {
    const params: Record<string, number> = {
      limit: PAGE_LIMIT
    };

    if (fromId === undefined) {
      params.startTime = startTime;
      params.endTime = endTime;
    } else {
      params.fromId = fromId;
    }

    const response = await axios.get(
      `${BASE_URL}${FUTURES_API_VERSION}/aggTrades`,
      {
        params: {
          symbol,
          ...params
        },
        timeout: 15000
      }
    );

    const batch = response.data as AggTrade[];

    if (!Array.isArray(batch)) {
      throw new Error("Format aggregate trades tidak valid");
    }

    if (batch.length === 0) {
      complete = true;
      break;
    }

    for (const trade of batch) {
      if (
        trade.T >= startTime &&
        trade.T <= endTime
      ) {
        all.push(trade);
      }
    }

    const last = batch[batch.length - 1];

    if (
      last.T >= endTime ||
      batch.length < PAGE_LIMIT
    ) {
      complete = true;
      break;
    }

    fromId = last.a + 1;
    await sleep(100);
  }

  const unique = new Map<number, AggTrade>();

  for (const trade of all) {
    unique.set(trade.a, trade);
  }

  return {
    trades: Array.from(unique.values()).sort(
      (a, b) => a.T - b.T
    ),
    complete
  };
}

function analyzeTrades(
  symbol: string,
  trades: AggTrade[],
  complete: boolean
): CVDResult {
  let buyQuote = 0;
  let sellQuote = 0;
  let buyTrades = 0;
  let sellTrades = 0;

  for (const trade of trades) {
    const quote =
      Number(trade.p) * Number(trade.q);

    if (!Number.isFinite(quote) || quote <= 0) {
      continue;
    }

    // Buyer is maker = seller was aggressive taker.
    if (trade.m) {
      sellQuote += quote;
      sellTrades++;
    } else {
      buyQuote += quote;
      buyTrades++;
    }
  }

  const totalQuote = buyQuote + sellQuote;
  const cvd = buyQuote - sellQuote;

  const deltaPercent =
    totalQuote > 0
      ? (cvd / totalQuote) * 100
      : 0;

  const firstPrice =
    trades.length > 0
      ? Number(trades[0].p)
      : 0;

  const lastPrice =
    trades.length > 0
      ? Number(trades[trades.length - 1].p)
      : 0;

  const priceChangePercent =
    firstPrice > 0
      ? ((lastPrice - firstPrice) / firstPrice) * 100
      : 0;

  let classification = "MIXED_FLOW";

  if (!complete || trades.length < MIN_TRADES || totalQuote <= 0) {
    classification = "INSUFFICIENT_DATA";
  } else if (
    deltaPercent >= 20 &&
    priceChangePercent < 0.10
  ) {
    classification = "BUY_ABSORPTION_CANDIDATE";
  } else if (
    deltaPercent <= -20 &&
    priceChangePercent > -0.10
  ) {
    classification = "SELL_ABSORPTION_CANDIDATE";
  } else if (
    deltaPercent >= 20 &&
    priceChangePercent >= 0.10
  ) {
    classification = "BUY_FLOW_WITH_PRICE";
  } else if (
    deltaPercent <= -20 &&
    priceChangePercent <= -0.10
  ) {
    classification = "SELL_FLOW_WITH_PRICE";
  }

  return {
    symbol,
    trades: trades.length,
    buyTrades,
    sellTrades,
    buyQuote,
    sellQuote,
    totalQuote,
    cvd,
    deltaPercent,
    firstPrice,
    lastPrice,
    priceChangePercent,
    classification,
    complete
  };
}

async function main() {
  console.log("\n" + moduleHeader(
    "GOATX CVD & ABSORPTION V1",
    "Candidate Coordinator V1 · Binance Aggregate Trades · 5m candle"
  ));

  const coordination = loadCoordination();
  const serverTime = await getServerTime();

  const coordinatorAge = serverTime - coordination.generatedAt;
  const radarAge = serverTime - coordination.radarSnapshotTime;

  if (
    coordinatorAge < 0 ||
    coordinatorAge > 15 * 60 * 1000
  ) {
    throw new Error(
      `Coordinator snapshot stale: ${Math.round(coordinatorAge / 1000)} sec`
    );
  }

  if (
    radarAge < 0 ||
    radarAge > 15 * 60 * 1000
  ) {
    throw new Error(
      `Underlying Radar snapshot stale: ${Math.round(radarAge / 1000)} sec`
    );
  }

  if (coordination.candleCloseTime >= serverTime) {
    throw new Error("Coordinator candle belum selesai");
  }

  const candidates = coordination.candidates.map(item => item.symbol);

  console.log("Candidate source: Candidate Coordinator V1");
  console.log("Coordinator age:", Math.round(coordinatorAge / 1000), "sec");
  console.log("Radar snapshot age:", Math.round(radarAge / 1000), "sec");
  console.log("Candidates:", candidates.length);
  console.log(
    "Candle:",
    new Date(coordination.candleOpenTime).toISOString()
  );
  console.log(
    "Window:",
    new Date(coordination.candleCloseTime).toISOString()
  );

  const results: CVDResult[] = [];
  const failures: string[] = [];
  const rows: string[][] = [];

  for (const symbol of candidates) {
    try {
      const data = await fetchAggTrades(
        symbol,
        coordination.candleOpenTime,
        coordination.candleCloseTime
      );

      const result = analyzeTrades(
        symbol,
        data.trades,
        data.complete
      );

      results.push(result);

      rows.push([
        symbol,
        String(result.trades),
        green("$" + Math.round(result.buyQuote)),
        red("$" + Math.round(result.sellQuote)),
        changeColored("$" + Math.round(result.cvd), result.cvd),
        changeColored(result.deltaPercent.toFixed(2) + "%", result.deltaPercent),
        changeColored(result.priceChangePercent.toFixed(3) + "%", result.priceChangePercent),
        classificationColored(result.classification),
        result.complete ? green("true") : red("false")
      ]);
    } catch (error: any) {
      failures.push(symbol);

      console.log(red(
        `${symbol} | FAILED: ${
          error.response?.status || error.message
        }`
      ));
    }

    await sleep(100);
  }

  if (rows.length) {
    console.log("\n" + table({
      columns: [
        { header: "SYMBOL" },
        { header: "TRADES", align: "right" },
        { header: "BUY", align: "right" },
        { header: "SELL", align: "right" },
        { header: "CVD", align: "right" },
        { header: "DELTA", align: "right" },
        { header: "PRICE CHG", align: "right" },
        { header: "CLASSIFICATION" },
        { header: "COMPLETE" }
      ],
      rows
    }));
  }

  fs.mkdirSync(
    path.dirname(OUTPUT_FILE),
    { recursive: true }
  );

  const output = {
    version: "CVD_ABSORPTION_V1",
    generatedAt: serverTime,
    coordinatorSnapshotTime: coordination.serverTime,
    radarSnapshotTime: coordination.radarSnapshotTime,
    candidateCoordinatorAgeMs: coordinatorAge,
    radarSnapshotAgeMs: radarAge,
    candleOpenTime: coordination.candleOpenTime,
    candleCloseTime: coordination.candleCloseTime,
    candidates: candidates.length,
    analyzed: results.length,
    failed: failures.length,
    failures,
    results
  };

  fs.appendFileSync(
    OUTPUT_FILE,
    JSON.stringify(output) + "\n"
  );

  console.log("\n===== CVD SUMMARY =====");
  console.log("Candidates:", candidates.length);
  console.log("Analyzed:", results.length);
  console.log("Failed:", failures.length);
  console.log(
    "Complete:",
    results.filter(r => r.complete).length,
    "/",
    results.length
  );
  console.log("Saved:", OUTPUT_FILE);
  console.log("Status: OBSERVATION ONLY — NOT A TRADE SIGNAL");
}

main().catch(error => {
  console.error("\nFATAL:", error.message);
  process.exitCode = 1;
});
