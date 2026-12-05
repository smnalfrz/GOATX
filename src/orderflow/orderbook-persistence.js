"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const axios_1 = __importDefault(require("axios"));
const binance_client_1 = require("../binance-client");
const promises_1 = require("node:fs/promises");
const theme_1 = require("../ui/theme");
const API = binance_client_1.BINANCE_API;
const COORDINATION_FILE = "data/snapshots/candidate-coordination.jsonl";
const OUTPUT_FILE = "data/snapshots/orderbook-persistence.jsonl";
const MAX_CANDIDATES = 20;
const CONCURRENCY = 4;
const DEPTH_LIMIT = 100;
const MAX_SNAPSHOT_AGE_MS = 15 * 60 * 1000;
const WALL_PRICE_TOLERANCE = 0.0005;
const MAX_HISTORY_GAP_MS = 150_000;
const STATE_FILE = "data/state/orderbook-wall-history-futures.json";
const levelHistory = new Map();
async function loadHistory() {
    try {
        const raw = await (0, promises_1.readFile)(STATE_FILE, "utf8");
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            throw new Error("Invalid wall history state");
        }
        for (const [key, entries] of Object.entries(parsed)) {
            if (!Array.isArray(entries)) {
                throw new Error("Invalid history entries: " + key);
            }
            const valid = entries.filter((x) => Number.isFinite(x.price) &&
                Number.isFinite(x.count) &&
                Number.isFinite(x.lastSeen) &&
                Number.isFinite(x.firstSeen));
            if (valid.length)
                levelHistory.set(key, valid);
        }
    }
    catch (error) {
        if (error.code !== "ENOENT")
            throw error;
    }
}
async function saveHistory() {
    const data = Object.fromEntries(levelHistory);
    const temp = STATE_FILE + ".tmp";
    await (0, promises_1.writeFile)(temp, JSON.stringify(data), "utf8");
    await (0, promises_1.rename)(temp, STATE_FILE);
}
function parseLevels(raw) {
    return raw
        .map(([p, q]) => {
        const price = Number(p);
        const quantity = Number(q);
        return {
            price,
            quantity,
            notional: price * quantity
        };
    })
        .filter(x => Number.isFinite(x.price) &&
        Number.isFinite(x.quantity) &&
        Number.isFinite(x.notional) &&
        x.price > 0 &&
        x.quantity > 0);
}
async function getServerTime() {
    const response = await axios_1.default.get(`${API}${binance_client_1.FUTURES_API_VERSION}/time`, {
        timeout: 15000
    });
    const time = Number(response.data?.serverTime);
    if (!Number.isFinite(time) || time <= 0) {
        throw new Error("Invalid Binance server time");
    }
    return time;
}
async function loadCoordination() {
    const raw = await (0, promises_1.readFile)(COORDINATION_FILE, "utf8");
    const lines = raw.trim().split("\n");
    if (!lines.length || !lines[0]) {
        throw new Error("Coordinator snapshot empty");
    }
    const snapshot = JSON.parse(lines[lines.length - 1]);
    if (snapshot.version !== "CANDIDATE_COORDINATION_V1" ||
        !Number.isFinite(snapshot.generatedAt) ||
        !Number.isFinite(snapshot.serverTime) ||
        !Number.isFinite(snapshot.radarSnapshotTime) ||
        !Number.isFinite(snapshot.radarSnapshotAgeMs) ||
        !Number.isFinite(snapshot.candleOpenTime) ||
        !Number.isFinite(snapshot.candleCloseTime) ||
        !Number.isInteger(snapshot.candidateCount) ||
        !Array.isArray(snapshot.candidates)) {
        throw new Error("Invalid Candidate Coordinator snapshot");
    }
    if (snapshot.candleOpenTime % 300000 !== 0 ||
        snapshot.candleCloseTime !== snapshot.candleOpenTime + 300000 - 1) {
        throw new Error("Invalid Coordinator candle boundaries");
    }
    if (snapshot.candidateCount < 1 ||
        snapshot.candidateCount > MAX_CANDIDATES ||
        snapshot.candidates.length !== snapshot.candidateCount) {
        throw new Error("Invalid Coordinator candidate count");
    }
    const symbols = new Set();
    for (const candidate of snapshot.candidates) {
        if (typeof candidate.symbol !== "string" ||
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
            typeof candidate.tier !== "string") {
            throw new Error("Invalid Coordinator candidate data");
        }
        symbols.add(candidate.symbol);
    }
    return snapshot;
}
async function fetchBook(symbol) {
    const response = await axios_1.default.get(`${API}${binance_client_1.FUTURES_API_VERSION}/depth`, {
        params: {
            symbol,
            limit: DEPTH_LIMIT
        },
        timeout: 15000
    });
    const bids = parseLevels(response.data?.bids ?? []);
    const asks = parseLevels(response.data?.asks ?? []);
    if (!bids.length || !asks.length) {
        throw new Error("Empty order book");
    }
    bids.sort((a, b) => b.price - a.price);
    asks.sort((a, b) => a.price - b.price);
    const bestBid = bids[0].price;
    const bestAsk = asks[0].price;
    if (bestAsk <= bestBid) {
        throw new Error("Invalid or crossed book");
    }
    const mid = (bestBid + bestAsk) / 2;
    const depth = (levels, side, distance) => levels
        .filter(level => {
        const deviation = Math.abs(level.price - mid) / mid;
        return deviation <= distance &&
            (side === "bid"
                ? level.price <= mid
                : level.price >= mid);
    })
        .reduce((sum, level) => sum + level.notional, 0);
    const bid1 = depth(bids, "bid", 0.01);
    const ask1 = depth(asks, "ask", 0.01);
    const total = bid1 + ask1;
    return {
        symbol,
        bestBid,
        bestAsk,
        midPrice: mid,
        spreadBps: ((bestAsk - bestBid) / mid) * 10000,
        bidDepth1: bid1,
        askDepth1: ask1,
        imbalance1: total > 0
            ? ((bid1 - ask1) / total) * 100
            : null,
        bids,
        asks
    };
}
function median(values) {
    if (!values.length)
        return 0;
    const sorted = [...values].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2
        ? sorted[mid]
        : (sorted[mid - 1] + sorted[mid]) / 2;
}
function trackWalls(symbol, side, levels, timestamp) {
    const notionals = levels.map(x => x.notional);
    const typicalSize = median(notionals);
    const threshold = typicalSize * 3;
    const walls = levels.filter(x => x.notional >= threshold && x.notional > 0);
    const key = `${symbol}:${side}`;
    const previous = levelHistory.get(key) ?? [];
    const matched = new Set();
    const nextHistory = [];
    const results = walls.map(level => {
        let bestIndex = -1;
        let bestDistance = Infinity;
        previous.forEach((old, index) => {
            if (matched.has(index) ||
                timestamp <= old.lastSeen ||
                timestamp - old.lastSeen > MAX_HISTORY_GAP_MS)
                return;
            const distance = Math.abs(level.price - old.price) / old.price;
            if (distance <= WALL_PRICE_TOLERANCE &&
                distance < bestDistance) {
                bestIndex = index;
                bestDistance = distance;
            }
        });
        const old = bestIndex >= 0 ? previous[bestIndex] : undefined;
        if (bestIndex >= 0)
            matched.add(bestIndex);
        const consecutiveObservations = old ? old.count + 1 : 1;
        const firstSeen = old ? old.firstSeen : timestamp;
        nextHistory.push({
            price: level.price,
            count: consecutiveObservations,
            lastSeen: timestamp,
            firstSeen
        });
        return {
            price: level.price,
            quantity: level.quantity,
            notional: level.notional,
            consecutiveObservations,
            firstSeen,
            persistenceSeconds: Math.max(0, Math.round((timestamp - firstSeen) / 1000))
        };
    });
    levelHistory.set(key, nextHistory);
    return results;
}
function cleanHistory(timestamp) {
    for (const [key, entries] of levelHistory.entries()) {
        const active = entries.filter(entry => timestamp >= entry.lastSeen &&
            timestamp - entry.lastSeen <= MAX_HISTORY_GAP_MS);
        if (active.length)
            levelHistory.set(key, active);
        else
            levelHistory.delete(key);
    }
}
async function main() {
    console.log("\n" + (0, theme_1.moduleHeader)("GOATX ORDER BOOK PERSISTENCE V2", "One-shot observation · Candidate Coordinator V1"));
    console.log("Mode: ONE-SHOT OBSERVATION");
    console.log("Candidate source: Candidate Coordinator V1");
    console.log("Wall price tolerance:", WALL_PRICE_TOLERANCE * 100, "%");
    console.log("History window:", MAX_HISTORY_GAP_MS / 1000, "seconds");
    try {
        await (0, promises_1.mkdir)("data/snapshots", { recursive: true });
        await (0, promises_1.mkdir)("data/state", { recursive: true });
        await loadHistory();
        const serverTime = await getServerTime();
        const coordination = await loadCoordination();
        const coordinatorAge = serverTime - coordination.generatedAt;
        const radarAge = serverTime - coordination.radarSnapshotTime;
        if (coordinatorAge < 0 || coordinatorAge > MAX_SNAPSHOT_AGE_MS) {
            throw new Error(`Coordinator stale: ${Math.round(coordinatorAge / 1000)} sec`);
        }
        if (radarAge < 0 || radarAge > MAX_SNAPSHOT_AGE_MS) {
            throw new Error(`Radar stale: ${Math.round(radarAge / 1000)} sec`);
        }
        if (coordination.candleCloseTime >= serverTime) {
            throw new Error("Coordinator candle has not fully closed");
        }
        const candidates = coordination.candidates;
        const results = [];
        const failures = [];
        console.log("Coordinator age:", Math.round(coordinatorAge / 1000), "sec");
        console.log("Radar age:", Math.round(radarAge / 1000), "sec");
        console.log("Candidates:", candidates.length);
        for (let i = 0; i < candidates.length; i += CONCURRENCY) {
            const batch = candidates.slice(i, i + CONCURRENCY);
            const settled = await Promise.allSettled(batch.map(candidate => fetchBook(candidate.symbol)));
            settled.forEach((result, index) => {
                const candidate = batch[index];
                if (result.status === "rejected") {
                    failures.push({
                        symbol: candidate.symbol,
                        reason: String(result.reason?.message ?? result.reason)
                    });
                    return;
                }
                const book = result.value;
                const bidWalls = trackWalls(candidate.symbol, "BID", book.bids, serverTime);
                const askWalls = trackWalls(candidate.symbol, "ASK", book.asks, serverTime);
                results.push({
                    symbol: candidate.symbol,
                    ratio: candidate.ratio,
                    score: candidate.score,
                    tier: candidate.tier,
                    quoteVolume24h: candidate.quoteVolume24h,
                    bestBid: book.bestBid,
                    bestAsk: book.bestAsk,
                    midPrice: book.midPrice,
                    spreadBps: book.spreadBps,
                    bidDepth1: book.bidDepth1,
                    askDepth1: book.askDepth1,
                    imbalance1: book.imbalance1,
                    bidWalls,
                    askWalls,
                    status: "OBSERVED"
                });
            });
            console.log("Progress:", Math.min(i + batch.length, candidates.length), "/", candidates.length);
        }
        cleanHistory(serverTime);
        await saveHistory();
        const output = {
            version: "ORDERBOOK_PERSISTENCE_V2",
            candidateSource: "CANDIDATE_COORDINATION_V1",
            observationId: serverTime,
            capturedAt: serverTime,
            coordinatorSnapshotTime: coordination.generatedAt,
            coordinatorAgeMs: coordinatorAge,
            radarSnapshotTime: coordination.radarSnapshotTime,
            radarSnapshotAgeMs: radarAge,
            candleOpenTime: coordination.candleOpenTime,
            candleCloseTime: coordination.candleCloseTime,
            candidates: candidates.length,
            analyzed: results.length,
            failed: failures.length,
            historySymbols: levelHistory.size,
            results,
            failures
        };
        await (0, promises_1.appendFile)(OUTPUT_FILE, JSON.stringify(output) + "\n", "utf8");
        results.sort((a, b) => Math.abs(b.imbalance1 ?? 0) - Math.abs(a.imbalance1 ?? 0));
        console.log("\n===== PERSISTENCE SUMMARY =====");
        console.log("Analyzed:", results.length);
        console.log("Failed:", failures.length);
        console.log("History symbols:", levelHistory.size);
        if (results.length) {
            console.log("\n" + (0, theme_1.dim)("Top 5 by |imbalance|:"));
            console.log((0, theme_1.table)({
                columns: [
                    { header: "#", align: "right" },
                    { header: "SYMBOL" },
                    { header: "IMBALANCE", align: "right" },
                    { header: "PERSIST BID", align: "right" },
                    { header: "PERSIST ASK", align: "right" }
                ],
                rows: results.slice(0, 5).map((x, index) => [
                    String(index + 1).padStart(2, "0"),
                    x.symbol,
                    x.imbalance1 == null
                        ? "UNKNOWN%"
                        : (0, theme_1.changeColored)(x.imbalance1.toFixed(2) + "%", x.imbalance1),
                    String(x.bidWalls.filter((w) => w.consecutiveObservations >= 2).length),
                    String(x.askWalls.filter((w) => w.consecutiveObservations >= 2).length)
                ])
            }));
        }
        console.log("Saved snapshot:", OUTPUT_FILE);
        console.log("Saved history:", STATE_FILE);
        console.log("MODE: ONE-SHOT — NO CONTINUOUS CYCLE");
    }
    catch (error) {
        console.error("PERSISTENCE FAILED:", error.response?.data?.msg ?? error.message);
        process.exitCode = 1;
    }
}
main().catch(error => {
    console.error("PERSISTENCE ERROR:", error.message);
    process.exitCode = 1;
});
//# sourceMappingURL=orderbook-persistence.js.map