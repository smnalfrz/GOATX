import axios from "axios";
import { BINANCE_API, FUTURES_API_VERSION } from "../binance-client";
import { appendFile, mkdir, readFile } from "node:fs/promises";
import { moduleHeader, dim, green, red } from "../ui/theme";

const API = BINANCE_API;
const INPUT_SIGNAL_EVENTS = "data/snapshots/signal-events.jsonl";
const INPUT_CONFLUENCE = "data/snapshots/market-confluence.jsonl";
const OUTPUT = "data/snapshots/historical-outcomes.jsonl";
const HORIZONS = [5, 15, 30, 60];
const MAX_SIGNAL_AGE_MS = 10 * 60 * 1000;
const MAX_SOURCE_AGE_MS = 5 * 60 * 1000;

type Event = {
  type: "SIGNAL" | "OUTCOME";
  id: string;
  symbol: string;
  [key: string]: any;
};

function parseTimestamp(value: any): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

async function readEvents(file: string): Promise<Event[]> {
  try {
    const raw = await readFile(file, "utf8");
    return raw.split("\n").filter(Boolean).map(line => JSON.parse(line));
  } catch {
    return [];
  }
}

async function main() {
  await mkdir("data/snapshots", { recursive: true });

  const now = Date.now();

  // Fetch current Futures ticker prices once (used as exit prices).
  const priceResponse = await axios.get(
    `${API}${FUTURES_API_VERSION}/ticker/price`,
    { timeout: 20000 }
  );

  if (!Array.isArray(priceResponse.data)) {
    throw new Error("Invalid Binance Futures ticker response");
  }

  const prices = new Map<string, number>();
  for (const row of priceResponse.data) {
    const price = Number(row.price);
    if (typeof row.symbol === "string" && Number.isFinite(price) && price > 0) {
      prices.set(row.symbol, price);
    }
  }

  const events = await readEvents(OUTPUT);
  const knownSignals = new Set(
    events.filter(x => x.type === "SIGNAL").map(x => x.id)
  );
  const knownOutcomes = new Set(
    events.filter(x => x.type === "OUTCOME").map(x => `${x.id}:${x.horizonMinutes}`)
  );

  const additions: Event[] = [];

  // Prefer signal events from the signal engine, which record the actual
  // Futures entry price and observation time at signal creation.
  const signalEvents = await readEvents(INPUT_SIGNAL_EVENTS);
  let signalsSource = "signal-events";

  let signalRows = signalEvents
    .filter(x => x.type === "SIGNAL")
    .filter(x => {
      const t = parseTimestamp(x.generatedAt);
      if (t === null) return false;
      return (now - t) <= MAX_SIGNAL_AGE_MS;
    });

  if (!signalRows.length) {
    // Fallback: market-confluence results without a recorded entry price.
    signalsSource = "market-confluence";
    const raw = await readFile(INPUT_CONFLUENCE, "utf8");
    const lines = raw.trim().split("\n").filter(Boolean);
    if (!lines.length) throw new Error("Market Confluence snapshot kosong");

    const snapshot = JSON.parse(lines[lines.length - 1]);
    if (!Array.isArray(snapshot.results)) {
      throw new Error("Invalid Market Confluence results");
    }

    const generatedAt = parseTimestamp(snapshot.generatedAt);
    const snapshotAge = now - generatedAt!;

    const sourceAges = Object.values(snapshot.source?.agesMs || {})
      .filter((x): x is number => typeof x === "number" && Number.isFinite(x));
    const sourceFresh =
      sourceAges.length > 0 &&
      Math.max(...sourceAges) <= MAX_SOURCE_AGE_MS;

    if (!snapshotFresh(generatedAt!, snapshotAge, MAX_SIGNAL_AGE_MS) || !sourceFresh) {
      console.log("Latest signal skipped: snapshot/source stale or invalid.");
    } else {
      for (const result of snapshot.results) {
        if (result.dataQuality !== "COMPLETE") continue;
        if (typeof result.symbol !== "string") continue;

        const entryPrice = prices.get(result.symbol);
        if (!entryPrice) continue;

        const id = `${snapshot.generatedAt}:${result.symbol}`;
        if (knownSignals.has(id)) continue;

        additions.push({
          type: "SIGNAL",
          id,
          symbol: result.symbol,
          signalGeneratedAt: snapshot.generatedAt,
          entryObservedAt: new Date(now).toISOString(),
          entryPrice,
          confluenceScore: result.confluenceScore,
          directionalIndex: result.directionalIndex,
          bias: result.bias,
          warnings: result.warnings || [],
          dataQuality: result.dataQuality,
          entrySource: "BINANCE_USD_S_M_FUTURES_TICKER_PRICE"
        });
      }
    }

    signalRows = additions.filter(x => x.type === "SIGNAL");
  }

  // Register any new signals discovered this run.
  for (const sig of signalRows) {
    if (!knownSignals.has(sig.id)) {
      additions.push(sig);
    }
  }

  const allSignals = [
    ...events.filter(x => x.type === "SIGNAL"),
    ...additions.filter(x => x.type === "SIGNAL")
  ];

  let newOutcomes = 0;

  for (const signal of allSignals) {
    const symbol = signal.symbol;
    const entryTime = parseTimestamp(signal.entryObservedAt);
    const entryPrice = Number(signal.entryPrice);

    if (entryTime === null || !Number.isFinite(entryTime)) continue;
    if (!Number.isFinite(entryPrice) || entryPrice <= 0) continue;

    const currentPrice = prices.get(symbol);
    if (!currentPrice) continue;

    for (const minutes of HORIZONS) {
      const key = `${signal.id}:${minutes}`;
      if (knownOutcomes.has(key)) continue;

      const targetTime = entryTime + minutes * 60 * 1000;
      if (now < targetTime) continue; // no lookahead bias: exit only after entry

      additions.push({
        type: "OUTCOME",
        id: signal.id,
        symbol,
        horizonMinutes: minutes,
        targetAt: new Date(targetTime).toISOString(),
        observedAt: new Date(now).toISOString(),
        observationLagMs: now - targetTime,
        entryPrice,
        exitPrice: currentPrice,
        returnPct: ((currentPrice / entryPrice) - 1) * 100
      });

      knownOutcomes.add(key);
      newOutcomes++;
    }
  }

  if (additions.length) {
    await appendFile(
      OUTPUT,
      additions.map(x => JSON.stringify(x)).join("\n") + "\n"
    );
  }

  const totalSignals = allSignals.length;
  const totalOutcomes = events.filter(x => x.type === "OUTCOME").length + newOutcomes;

  console.log("\n" + moduleHeader(
    "GOATX HISTORICAL COLLECTOR (FUTURES)",
    "Binance Futures ticker prices · Signal & outcome history"
  ));
  console.log(dim("Signals source:") + " " + signalsSource);
  console.log(dim("Snapshot:") + " " + (signalEvents.length ? "signal-events.jsonl" : "market-confluence.jsonl"));
  console.log(dim("Snapshot age:") + " " + Math.round((now - parseTimestamp(signalEvents[0]?.generatedAt ?? Date.now())!) / 1000) + " sec");
  console.log(dim("Fresh sources:") + " " + (signalRows.length > 0 ? green("true") : red("false")));
  console.log(dim("New signals:") + " " + additions.filter(x => x.type === "SIGNAL").length);
  console.log(dim("New outcomes:") + " " + newOutcomes);
  console.log(dim("Total signals:") + " " + totalSignals);
  console.log(dim("Total outcomes:") + " " + totalOutcomes);
  console.log(dim("Saved:") + " " + OUTPUT);
  console.log("Status: HISTORICAL OBSERVATION — NOT A TRADE SIGNAL");
}

function snapshotFresh(generatedAt: number, snapshotAge: number, maxAge: number): boolean {
  return Number.isFinite(generatedAt) &&
    snapshotAge >= 0 &&
    snapshotAge <= maxAge;
}

main().catch(error => {
  console.error("HISTORICAL COLLECTOR ERROR:", error.message);
  process.exitCode = 1;
});
