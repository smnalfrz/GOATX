"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const axios_1 = __importDefault(require("axios"));
const binance_client_1 = require("../binance-client");
const promises_1 = require("fs/promises");
const theme_1 = require("../ui/theme");
function statusColored(status) {
    if (status === "BUYER DOMINANCE")
        return (0, theme_1.green)(status);
    if (status === "SELLER DOMINANCE")
        return (0, theme_1.red)(status);
    if (status === "DATA INCOMPLETE" || status === "INSUFFICIENT DATA") {
        return (0, theme_1.yellow)(status);
    }
    return status;
}
const API = binance_client_1.BINANCE_API;
const COORDINATION_FILE = "data/snapshots/candidate-coordination.jsonl";
const OUTPUT_FILE = "data/snapshots/trade-flow.jsonl";
const WINDOW_MS = 5 * 60 * 1000;
const MIN_TRADES = 20;
const PAGE_LIMIT = 1000;
const MAX_PAGES = 10;
const MAX_SNAPSHOT_AGE_MS = 15 * 60 * 1000;
async function fetchBinanceTime() {
    const before = Date.now();
    const response = await axios_1.default.get(`${API}${binance_client_1.FUTURES_API_VERSION}/time`, { timeout: 10000 });
    const after = Date.now();
    const serverTime = Number(response.data.serverTime);
    if (!Number.isFinite(serverTime)) {
        throw new Error("Invalid Binance server time");
    }
    const deviceMidpoint = (before + after) / 2;
    return {
        serverTime,
        deviceTime: after,
        offset: serverTime - deviceMidpoint
    };
}
async function loadCandidates(binanceServerTime) {
    const raw = await (0, promises_1.readFile)(COORDINATION_FILE, "utf8");
    const lines = raw.trim().split("\n");
    const lastLine = lines[lines.length - 1];
    if (!lastLine) {
        throw new Error("Candidate Coordinator snapshot is empty");
    }
    const coordination = JSON.parse(lastLine);
    if (coordination.version !== "CANDIDATE_COORDINATION_V1" ||
        !Number.isFinite(coordination.serverTime) ||
        !Number.isFinite(coordination.radarSnapshotTime) ||
        !Number.isFinite(coordination.radarSnapshotAgeMs) ||
        !Number.isFinite(coordination.candleOpenTime) ||
        !Number.isFinite(coordination.candleCloseTime) ||
        !Number.isFinite(coordination.universe) ||
        !Number.isFinite(coordination.candidateCount) ||
        !Array.isArray(coordination.candidates)) {
        throw new Error("Invalid Candidate Coordinator snapshot");
    }
    const snapshotAge = binanceServerTime - coordination.serverTime;
    const radarSnapshotAge = binanceServerTime - coordination.radarSnapshotTime;
    const candleAge = binanceServerTime - coordination.candleCloseTime;
    if (snapshotAge < 0 ||
        snapshotAge > MAX_SNAPSHOT_AGE_MS) {
        throw new Error("Candidate Coordinator snapshot is stale or invalid");
    }
    if (radarSnapshotAge < 0 ||
        radarSnapshotAge > MAX_SNAPSHOT_AGE_MS) {
        throw new Error("Underlying Radar snapshot is stale or invalid");
    }
    if (coordination.candleOpenTime % WINDOW_MS !== 0 ||
        coordination.candleCloseTime !==
            coordination.candleOpenTime + WINDOW_MS - 1) {
        throw new Error("Invalid Coordinator candle boundaries");
    }
    if (coordination.candleCloseTime >= binanceServerTime ||
        candleAge < 0 ||
        candleAge > MAX_SNAPSHOT_AGE_MS) {
        throw new Error("Coordinator candle is not valid or fully closed");
    }
    const candidates = coordination.candidates;
    if (candidates.length === 0 ||
        candidates.length > 20 ||
        coordination.candidateCount !== candidates.length) {
        throw new Error("Invalid Coordinator candidate count");
    }
    const symbols = new Set();
    for (const item of candidates) {
        if (typeof item.symbol !== "string" ||
            !item.symbol.endsWith("USDT") ||
            symbols.has(item.symbol) ||
            !Number.isFinite(item.ratio) ||
            !Number.isFinite(item.currentVolume) ||
            !Number.isFinite(item.averageVolume) ||
            !Number.isFinite(item.priceChange) ||
            !Number.isFinite(item.quoteVolume24h) ||
            !Number.isFinite(item.trades24h) ||
            !Number.isFinite(item.score) ||
            typeof item.tier !== "string" ||
            item.ratio < 0 ||
            item.currentVolume < 0 ||
            item.averageVolume < 0 ||
            item.quoteVolume24h < 0 ||
            item.trades24h < 0) {
            throw new Error("Invalid Coordinator candidate: " + item.symbol);
        }
        symbols.add(item.symbol);
    }
    return {
        candidates,
        snapshotAge,
        radarSnapshotAge,
        universe: coordination.universe,
        candleOpenTime: coordination.candleOpenTime,
        candleCloseTime: coordination.candleCloseTime,
        coordinatorSnapshotTime: coordination.serverTime,
        radarSnapshotTime: coordination.radarSnapshotTime
    };
}
async function fetchTrades(symbol, startTime, endTime) {
    const all = [];
    let fromId;
    let pages = 0;
    let complete = false;
    while (pages < MAX_PAGES) {
        const params = {
            symbol,
            limit: PAGE_LIMIT
        };
        if (fromId === undefined) {
            params.startTime = startTime;
            params.endTime = endTime;
        }
        else {
            params.fromId = fromId;
        }
        const response = await axios_1.default.get(`${API}${binance_client_1.FUTURES_API_VERSION}/aggTrades`, { params, timeout: 15000 });
        if (!Array.isArray(response.data)) {
            throw new Error("Invalid Binance aggTrades response");
        }
        const batch = response.data;
        pages++;
        if (batch.length === 0) {
            complete = true;
            break;
        }
        for (const trade of batch) {
            if (trade.T >= startTime && trade.T <= endTime) {
                all.push(trade);
            }
        }
        const last = batch[batch.length - 1];
        if (!last) {
            complete = true;
            break;
        }
        if (last.T >= endTime ||
            batch.length < PAGE_LIMIT) {
            complete = true;
            break;
        }
        fromId = last.a + 1;
    }
    return {
        trades: all,
        pages,
        complete
    };
}
async function analyze(candidate, startTime, endTime) {
    const data = await fetchTrades(candidate.symbol, startTime, endTime);
    const trades = data.trades;
    let buy = 0;
    let sell = 0;
    for (const trade of trades) {
        const value = Number(trade.p) * Number(trade.q);
        if (!Number.isFinite(value))
            continue;
        if (trade.m)
            sell += value;
        else
            buy += value;
    }
    const total = buy + sell;
    const buyRatio = total > 0 ? buy / total : 0;
    const first = trades[0];
    const last = trades[trades.length - 1];
    const firstPrice = first ? Number(first.p) : 0;
    const lastPrice = last ? Number(last.p) : 0;
    const priceChange = firstPrice > 0
        ? ((lastPrice - firstPrice) / firstPrice) * 100
        : 0;
    let status = "BALANCED";
    if (!data.complete) {
        status = "DATA INCOMPLETE";
    }
    else if (trades.length < MIN_TRADES) {
        status = "INSUFFICIENT DATA";
    }
    else if (buyRatio >= 0.60) {
        status = "BUYER DOMINANCE";
    }
    else if (buyRatio <= 0.40) {
        status = "SELLER DOMINANCE";
    }
    return {
        symbol: candidate.symbol,
        score: candidate.score ?? 0,
        tier: candidate.tier ?? "UNKNOWN",
        radarRatio: candidate.ratio,
        currentVolume: candidate.currentVolume,
        volume24h: candidate.quoteVolume24h,
        trades24h: candidate.trades24h,
        trades: trades.length,
        pages: data.pages,
        complete: data.complete,
        buy,
        sell,
        net: buy - sell,
        buyRatio,
        priceChange,
        status
    };
}
async function main() {
    console.log("\n" + (0, theme_1.moduleHeader)("GOATX TRADE FLOW V4.3", "Aggregate Trades · Server Time · Coordinator V1 · Full USDⓈ-M Futures · Shared ranking · Radar 5m candle"));
    try {
        const clock = await fetchBinanceTime();
        console.log("\n===== CLOCK SYNCHRONIZATION =====");
        console.log("Binance server UTC:", new Date(clock.serverTime).toISOString());
        console.log("Device UTC:", new Date(clock.deviceTime).toISOString());
        console.log("Server-device offset:", clock.offset.toFixed(0), "ms");
        const loaded = await loadCandidates(clock.serverTime);
        const startTime = loaded.candleOpenTime;
        const endTime = loaded.candleCloseTime;
        console.log("\n===== RADAR CANDLE ALIGNMENT =====");
        console.log("Candle open UTC:", new Date(startTime).toISOString());
        console.log("Candle close UTC:", new Date(endTime).toISOString());
        console.log("Window source: Candidate Coordinator V1 snapshot");
        console.log("Timestamp validation: PASSED");
        console.log("All candidates use the SAME completed candle");
        console.log("\n===== CANDIDATE SELECTION =====");
        console.log("Radar universe:", loaded.universe);
        console.log("Coordinator age:", Math.round(loaded.snapshotAge / 1000), "seconds");
        console.log("Candidates selected:", loaded.candidates.length);
        const results = [];
        const failures = [];
        const rows = [];
        for (const candidate of loaded.candidates) {
            try {
                const r = await analyze(candidate, startTime, endTime);
                results.push(r);
                rows.push([
                    r.symbol,
                    r.tier,
                    r.score.toFixed(1) + "/100",
                    r.radarRatio.toFixed(2) + "x",
                    "$" + r.currentVolume.toFixed(2),
                    (0, theme_1.green)("$" + r.buy.toFixed(2)),
                    (0, theme_1.red)("$" + r.sell.toFixed(2)),
                    (0, theme_1.changeColored)("$" + r.net.toFixed(2), r.net),
                    (r.buyRatio * 100).toFixed(1) + "%",
                    (0, theme_1.changeColored)(r.priceChange.toFixed(3) + "%", r.priceChange),
                    statusColored(r.status),
                    r.complete ? (0, theme_1.green)("COMPLETE") : (0, theme_1.red)("INCOMPLETE")
                ]);
            }
            catch (error) {
                const message = error.response?.data?.msg ?? error.message;
                failures.push({
                    symbol: candidate.symbol,
                    error: String(message)
                });
            }
            await new Promise(resolve => setTimeout(resolve, 150));
        }
        if (rows.length) {
            console.log("\n" + (0, theme_1.table)({
                columns: [
                    { header: "SYMBOL" },
                    { header: "TIER" },
                    { header: "SCORE", align: "right" },
                    { header: "RADAR", align: "right" },
                    { header: "VOL 5M", align: "right" },
                    { header: "BUY", align: "right" },
                    { header: "SELL", align: "right" },
                    { header: "NET", align: "right" },
                    { header: "BUY%", align: "right" },
                    { header: "PRICE CHG", align: "right" },
                    { header: "STATUS" },
                    { header: "COVERAGE" }
                ],
                rows
            }));
        }
        for (const failure of failures) {
            console.log((0, theme_1.red)(`${failure.symbol} | DATA ERROR: ${failure.error}`));
        }
        const completeCoverage = results.length === loaded.candidates.length &&
            results.every(item => item.complete);
        const snapshot = {
            version: "TRADE_FLOW_V1",
            generatedAt: Date.now(),
            serverTime: clock.serverTime,
            deviceTime: clock.deviceTime,
            clockOffsetMs: clock.offset,
            coordinatorSnapshotTime: loaded.coordinatorSnapshotTime,
            radarSnapshotTime: loaded.radarSnapshotTime,
            candidateCoordinatorAgeMs: loaded.snapshotAge,
            radarSnapshotAgeMs: loaded.radarSnapshotAge,
            candleOpenTime: startTime,
            candleCloseTime: endTime,
            universe: loaded.universe,
            candidates: loaded.candidates.length,
            analyzed: results.length,
            failed: failures.length,
            complete: completeCoverage,
            failures,
            results
        };
        await (0, promises_1.appendFile)(OUTPUT_FILE, JSON.stringify(snapshot) + "\n", "utf8");
        console.log("\n===== GOATX TRADE FLOW V4.3 SUMMARY =====");
        console.log((0, theme_1.dim)("Radar universe:") + " " + loaded.universe);
        console.log((0, theme_1.dim)("Selected:") + " " + loaded.candidates.length);
        console.log((0, theme_1.dim)("Priority:") + " " +
            loaded.candidates.filter(x => x.tier === "PRIORITY").length);
        console.log((0, theme_1.dim)("Secondary:") + " " +
            loaded.candidates.filter(x => x.tier === "SECONDARY").length);
        console.log((0, theme_1.dim)("Low liquidity:") + " " +
            loaded.candidates.filter(x => x.tier === "LOW LIQUIDITY").length);
        console.log((0, theme_1.dim)("Analyzed:") + " " + results.length);
        console.log((0, theme_1.dim)("Failed:") + " " +
            (failures.length > 0 ? (0, theme_1.red)(String(failures.length)) : (0, theme_1.green)("0")));
        console.log((0, theme_1.dim)("Complete coverage:") + " " +
            (completeCoverage ? (0, theme_1.green)("true") : (0, theme_1.red)("false")));
        console.log((0, theme_1.dim)("Analysis window:") + " " +
            new Date(startTime).toISOString() +
            " to " +
            new Date(endTime).toISOString());
        console.log((0, theme_1.dim)("Saved:") + " " + OUTPUT_FILE);
        console.log("Status: OBSERVATION ONLY — NOT A TRADE SIGNAL");
    }
    catch (error) {
        console.log("\nSCANNER ERROR:", error.message);
    }
}
main();
//# sourceMappingURL=trade-flow.js.map