"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const axios_1 = __importDefault(require("axios"));
const binance_client_1 = require("../binance-client");
const promises_1 = require("node:fs/promises");
const API = binance_client_1.BINANCE_API;
const RADAR_FILE = "data/snapshots/volume-radar.jsonl";
const OUTPUT_FILE = "data/snapshots/candidate-coordination.jsonl";
const WINDOW_MS = 5 * 60 * 1000;
const MAX_SNAPSHOT_AGE_MS = 15 * 60 * 1000;
const MAX_CANDIDATES = 20;
const STANDARD_SLOTS = 15;
const LOW_LIQUIDITY_SLOTS = 5;
async function getServerTime() {
    const response = await axios_1.default.get(`${API}${binance_client_1.FUTURES_API_VERSION}/time`, { timeout: 15000 });
    const serverTime = Number(response.data.serverTime);
    if (!Number.isFinite(serverTime)) {
        throw new Error("Invalid Binance server time");
    }
    return serverTime;
}
function percentileRanks(candidates, getter) {
    const sorted = [...candidates].sort((a, b) => getter(a) - getter(b));
    const ranks = new Map();
    if (sorted.length <= 1) {
        for (const item of sorted) {
            ranks.set(item.symbol, 50);
        }
        return ranks;
    }
    sorted.forEach((item, index) => {
        ranks.set(item.symbol, (index / (sorted.length - 1)) * 100);
    });
    return ranks;
}
function classifyTier(candidate) {
    if (candidate.quoteVolume24h >= 500000 &&
        candidate.currentVolume >= 500 &&
        candidate.trades24h >= 1000) {
        return "PRIORITY";
    }
    if (candidate.quoteVolume24h >= 100000 &&
        candidate.currentVolume >= 100 &&
        candidate.trades24h >= 300) {
        return "SECONDARY";
    }
    return "LOW LIQUIDITY";
}
function rankCandidates(candidates) {
    const anomalyRanks = percentileRanks(candidates, x => Math.log1p(Math.max(0, x.ratio)));
    const volumeRanks = percentileRanks(candidates, x => Math.log1p(Math.max(0, x.currentVolume)));
    const tradeRanks = percentileRanks(candidates, x => Math.log1p(Math.max(0, x.trades24h)));
    const liquidityRanks = percentileRanks(candidates, x => Math.log1p(Math.max(0, x.quoteVolume24h)));
    const ranked = candidates.map(candidate => {
        const score = (anomalyRanks.get(candidate.symbol) ?? 0) * 0.35 +
            (volumeRanks.get(candidate.symbol) ?? 0) * 0.25 +
            (tradeRanks.get(candidate.symbol) ?? 0) * 0.20 +
            (liquidityRanks.get(candidate.symbol) ?? 0) * 0.20;
        return {
            ...candidate,
            score,
            tier: classifyTier(candidate)
        };
    });
    ranked.sort((a, b) => b.score - a.score);
    const selected = ranked.slice(0, STANDARD_SLOTS);
    const selectedSymbols = new Set(selected.map(item => item.symbol));
    const lowLiquidity = ranked
        .filter(item => item.tier === "LOW LIQUIDITY" &&
        !selectedSymbols.has(item.symbol))
        .sort((a, b) => {
        const anomalyDiff = b.ratio - a.ratio;
        if (anomalyDiff !== 0) {
            return anomalyDiff;
        }
        return b.currentVolume - a.currentVolume;
    })
        .slice(0, LOW_LIQUIDITY_SLOTS);
    for (const item of lowLiquidity) {
        if (selected.length >= MAX_CANDIDATES)
            break;
        selected.push(item);
        selectedSymbols.add(item.symbol);
    }
    if (selected.length < MAX_CANDIDATES) {
        for (const item of ranked) {
            if (selected.length >= MAX_CANDIDATES)
                break;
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
async function loadRadar() {
    const raw = await (0, promises_1.readFile)(RADAR_FILE, "utf8");
    const lines = raw.trim().split("\n");
    const lastLine = lines[lines.length - 1];
    if (!lastLine) {
        throw new Error("Radar snapshot is empty");
    }
    const snapshot = JSON.parse(lastLine);
    if (snapshot.version !== "V5" ||
        !Number.isFinite(snapshot.serverTime) ||
        !Number.isFinite(snapshot.candleOpenTime) ||
        !Number.isFinite(snapshot.candleCloseTime) ||
        !Number.isFinite(snapshot.universe) ||
        !Array.isArray(snapshot.results)) {
        throw new Error("Invalid Radar V5 snapshot");
    }
    const serverTime = await getServerTime();
    const snapshotAge = serverTime - snapshot.serverTime;
    const candleAge = serverTime - snapshot.candleCloseTime;
    if (snapshotAge < 0 ||
        snapshotAge > MAX_SNAPSHOT_AGE_MS) {
        throw new Error("Radar snapshot is stale or invalid");
    }
    if (snapshot.candleOpenTime % WINDOW_MS !== 0 ||
        snapshot.candleCloseTime !==
            snapshot.candleOpenTime + WINDOW_MS - 1) {
        throw new Error("Invalid Radar candle boundaries");
    }
    if (snapshot.candleCloseTime >= serverTime ||
        candleAge < 0 ||
        candleAge > MAX_SNAPSHOT_AGE_MS) {
        throw new Error("Radar candle is not valid or fully closed");
    }
    return {
        snapshot,
        serverTime,
        snapshotAge
    };
}
async function main() {
    console.log("\n===== GOATX CANDIDATE COORDINATOR V1 =====");
    const loaded = await loadRadar();
    const snapshot = loaded.snapshot;
    const unique = new Map();
    for (const item of snapshot.results) {
        if (typeof item.symbol !== "string" ||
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
            item.trades24h < 0) {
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
    await (0, promises_1.mkdir)("data/snapshots", { recursive: true });
    await (0, promises_1.appendFile)(OUTPUT_FILE, JSON.stringify(output) + "\n", "utf8");
    const UI = {
        reset: "\x1b[0m",
        bold: "\x1b[1m",
        cyan: "\x1b[38;5;81m",
        green: "\x1b[38;5;78m",
        yellow: "\x1b[38;5;221m",
        red: "\x1b[38;5;203m",
        gray: "\x1b[38;5;245m",
        white: "\x1b[38;5;255m"
    };
    const paint = (v, c) => c + v + UI.reset;
    const priority = candidates.filter(x => x.tier === "PRIORITY").length;
    const secondary = candidates.filter(x => x.tier === "SECONDARY").length;
    const low = candidates.filter(x => x.tier === "LOW LIQUIDITY").length;
    console.log("");
    console.log(paint("  GOATX / CANDIDATE INTELLIGENCE", UI.cyan + UI.bold));
    console.log(paint("  ──────────────────────────────", UI.gray));
    console.log("  UNIVERSE       " + snapshot.universe);
    console.log("  VALID PAIRS    " + valid.length);
    console.log("  SELECTED       " + candidates.length);
    console.log("");
    console.log(paint("  PRIORITY    " + priority, UI.green));
    console.log(paint("  SECONDARY   " + secondary, UI.yellow));
    console.log(paint("  LOW LIQUID  " + low, UI.gray));
    console.log(paint("  ──────────────────────────────", UI.gray));
    console.log(paint("  SELECTED CANDIDATES", UI.white + UI.bold));
    if (!candidates.length) {
        console.log(paint("  No candidates found.", UI.gray));
    }
    candidates.forEach((item, index) => {
        const tierColor = item.tier === "PRIORITY" ? UI.green
            : item.tier === "SECONDARY" ? UI.yellow : UI.gray;
        console.log("");
        console.log("  " + paint(String(index + 1).padStart(2, "0"), UI.gray) +
            " " + paint(String(item.symbol), UI.white + UI.bold));
        console.log("     SCORE   " + paint(item.score.toFixed(2), UI.cyan));
        console.log("     TIER    " + paint(item.tier, tierColor));
        console.log("     RATIO   " + item.ratio.toFixed(2) + "x");
    });
    console.log("");
    console.log(paint("  ──────────────────────────────", UI.gray));
    console.log("  Candle: " + new Date(snapshot.candleOpenTime).toISOString());
    console.log(paint("  STATUS: SUCCESS", UI.green));
    console.log("  Snapshot saved.");
}
main().catch(error => {
    console.error("\nCOORDINATOR FAILED:", error.message);
    process.exitCode = 1;
});
//# sourceMappingURL=candidate-coordinator.js.map