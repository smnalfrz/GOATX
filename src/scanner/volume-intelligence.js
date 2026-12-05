"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const axios_1 = __importDefault(require("axios"));
const binance_client_1 = require("../binance-client");
const promises_1 = require("node:fs/promises");
const market_filter_1 = require("./market-filter");
const theme_1 = require("../ui/theme");
const API = binance_client_1.BINANCE_API;
const CONCURRENCY = 6;
const SNAPSHOT_FILE = "data/snapshots/volume-radar.jsonl";
const INTERVAL_MS = 5 * 60 * 1000;
const BASELINE_CANDLES = 20;
async function getBinanceTime() {
    const before = Date.now();
    const response = await axios_1.default.get(`${API}${binance_client_1.FUTURES_API_VERSION}/time`, { timeout: 15000 });
    const after = Date.now();
    const serverTime = Number(response.data.serverTime);
    if (!Number.isFinite(serverTime)) {
        throw new Error("Invalid Binance server time");
    }
    const deviceTime = Math.floor((before + after) / 2);
    return {
        serverTime,
        deviceTime,
        offset: serverTime - deviceTime
    };
}
async function getAnomaly(candidate, window) {
    try {
        const startTime = window.candleOpenTime -
            BASELINE_CANDLES * INTERVAL_MS;
        const response = await axios_1.default.get(`${API}${binance_client_1.FUTURES_API_VERSION}/klines`, {
            params: {
                symbol: candidate.symbol,
                interval: "5m",
                startTime,
                endTime: window.candleCloseTime,
                limit: BASELINE_CANDLES + 1
            },
            timeout: 20000
        });
        const candles = response.data;
        if (!Array.isArray(candles) ||
            candles.length !== BASELINE_CANDLES + 1) {
            return null;
        }
        const current = candles[candles.length - 1];
        const previous = candles.slice(0, BASELINE_CANDLES);
        if (Number(current[0]) !== window.candleOpenTime) {
            return null;
        }
        for (let i = 0; i < previous.length; i++) {
            const expectedOpen = startTime + i * INTERVAL_MS;
            if (Number(previous[i][0]) !== expectedOpen) {
                return null;
            }
        }
        const currentVolume = Number(current[7]);
        const previousVolumes = previous.map((c) => Number(c[7]));
        if (!Number.isFinite(currentVolume) ||
            previousVolumes.length !== BASELINE_CANDLES ||
            previousVolumes.some((v) => !Number.isFinite(v))) {
            return null;
        }
        const averageVolume = previousVolumes.reduce((sum, value) => sum + value, 0) / BASELINE_CANDLES;
        if (averageVolume <= 0)
            return null;
        const ratio = currentVolume / averageVolume;
        const open = Number(current[1]);
        const close = Number(current[4]);
        const priceChange = open > 0
            ? ((close - open) / open) * 100
            : 0;
        return {
            symbol: candidate.symbol,
            ratio,
            currentVolume,
            averageVolume,
            priceChange,
            quoteVolume24h: candidate.quoteVolume,
            trades24h: candidate.trades24h
        };
    }
    catch {
        return null;
    }
}
async function saveSnapshot(data) {
    await (0, promises_1.mkdir)("data/snapshots", { recursive: true });
    await (0, promises_1.appendFile)(SNAPSHOT_FILE, JSON.stringify(data) + "\n", "utf8");
}
async function main() {
    console.log("\n" + (0, theme_1.moduleHeader)("GOATX FULL MARKET RADAR V5", "FULL BINANCE USDⓈ-M FUTURES USDT · 5M · BASELINE 20 CANDLES"));
    console.log("Mode: FULL BINANCE USDⓈ-M FUTURES USDT");
    console.log("Time source: Binance Server Time");
    console.log("Timeframe: 5m");
    console.log("Baseline: 20 completed candles");
    console.log("Loading market universe...\n");
    try {
        const clock = await getBinanceTime();
        const candleOpenTime = Math.floor(clock.serverTime / INTERVAL_MS) *
            INTERVAL_MS -
            INTERVAL_MS;
        const candleCloseTime = candleOpenTime + INTERVAL_MS - 1;
        const window = {
            serverTime: clock.serverTime,
            candleOpenTime,
            candleCloseTime
        };
        console.log("===== BINANCE CLOCK SYNC =====");
        console.log("Binance UTC:", new Date(clock.serverTime).toISOString());
        console.log("Device UTC:", new Date(clock.deviceTime).toISOString());
        console.log("Server-device offset:", clock.offset, "ms");
        console.log("\n===== LOCKED CANDLE WINDOW =====");
        console.log("Candle open UTC:", new Date(candleOpenTime).toISOString());
        console.log("Candle close UTC:", new Date(candleCloseTime).toISOString());
        console.log("Window: LAST COMPLETED 5m CANDLE");
        console.log("All pairs use the SAME candle\n");
        const [infoRes, tickerRes] = await Promise.all([
            axios_1.default.get(`${API}${binance_client_1.FUTURES_API_VERSION}/exchangeInfo`, {
                timeout: 30000
            }),
            axios_1.default.get(`${API}${binance_client_1.FUTURES_API_VERSION}/ticker/24hr`, {
                timeout: 30000
            })
        ]);
        const info = infoRes.data;
        const ticker = tickerRes.data;
        if (!Array.isArray(info.symbols) ||
            !Array.isArray(ticker)) {
            throw new Error("Invalid Binance API response");
        }
        const eligible = new Set(info.symbols
            .filter((s) => (0, market_filter_1.isEligibleFuturesUsdt)(s))
            .map((s) => s.symbol));
        const candidates = ticker
            .filter((t) => eligible.has(t.symbol))
            .map((t) => ({
            symbol: t.symbol,
            quoteVolume: Number(t.quoteVolume),
            trades24h: Number(t.count)
        }))
            .filter((t) => Number.isFinite(t.quoteVolume) &&
            Number.isFinite(t.trades24h));
        console.log("Eligible pairs:", candidates.length);
        console.log("Liquidity floor: NONE");
        console.log("Pair limit: NONE");
        console.log("\nScanning all pairs...\n");
        const results = [];
        let failed = 0;
        for (let i = 0; i < candidates.length; i += CONCURRENCY) {
            const batch = candidates.slice(i, i + CONCURRENCY);
            const batchResults = await Promise.all(batch.map(candidate => getAnomaly(candidate, window)));
            for (const result of batchResults) {
                if (result) {
                    results.push(result);
                }
                else {
                    failed++;
                }
            }
            console.log(`Progress: ${Math.min(i + CONCURRENCY, candidates.length)}/${candidates.length}`);
        }
        results.sort((a, b) => b.ratio - a.ratio);
        const snapshot = {
            version: "V5",
            scanStartedAt: new Date(clock.serverTime).toISOString(),
            savedAt: new Date(clock.serverTime).toISOString(),
            serverTime: clock.serverTime,
            deviceTime: clock.deviceTime,
            clockOffsetMs: clock.offset,
            candleOpenTime,
            candleCloseTime,
            candleOpenISO: new Date(candleOpenTime).toISOString(),
            candleCloseISO: new Date(candleCloseTime).toISOString(),
            market: "BINANCE_USD_S_M_FUTURES_USDT",
            timeframe: "5m",
            baselineCandles: BASELINE_CANDLES,
            universe: candidates.length,
            analyzed: results.length,
            failed,
            results
        };
        await saveSnapshot(snapshot);
        console.log("\n===== TOP 30 VOLUME ANOMALIES =====\n");
        console.log((0, theme_1.table)({
            columns: [
                { header: "#", align: "right" },
                { header: "SYMBOL" },
                { header: "VOLUME", align: "right" },
                { header: "5M", align: "right" },
                { header: "BASELINE", align: "right" },
                { header: "PRICE", align: "right" },
                { header: "24H", align: "right" },
                { header: "LIQUIDITY" },
            ],
            rows: results.slice(0, 30).map((item, index) => {
                const liquidity = item.quoteVolume24h < 100000 ? "LOW" :
                    item.quoteVolume24h < 1000000 ? "MEDIUM" :
                        "HIGH";
                return [
                    String(index + 1).padStart(2, "0"),
                    item.symbol,
                    (0, theme_1.ratioColored)("x" + item.ratio.toFixed(2), item.ratio),
                    "$" + item.currentVolume.toFixed(0),
                    "$" + item.averageVolume.toFixed(0),
                    (0, theme_1.changeColored)(item.priceChange.toFixed(2) + "%", item.priceChange),
                    "$" + item.quoteVolume24h.toFixed(0),
                    liquidity,
                ];
            }),
        }));
        console.log("\n===== SNAPSHOT SAVED =====");
        console.log("File:", SNAPSHOT_FILE);
        console.log("Server timestamp:", snapshot.savedAt);
        console.log("Candle open:", snapshot.candleOpenISO);
        console.log("Candle close:", snapshot.candleCloseISO);
        console.log("\n===== SCAN SUMMARY =====");
        console.log("Universe:", candidates.length);
        console.log("Analyzed:", results.length);
        console.log("Failed:", failed);
        console.log("Status: DATA ONLY — NOT A TRADE SIGNAL");
    }
    catch (error) {
        console.log("\nRADAR FAILED:", error.message);
    }
}
main();
//# sourceMappingURL=volume-intelligence.js.map