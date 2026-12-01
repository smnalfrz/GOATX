"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const axios_1 = __importDefault(require("axios"));
const binance_client_1 = require("../binance-client");
const market_filter_1 = require("./market-filter");
const API = binance_client_1.BINANCE_API;
const UI = {
    reset: "\x1b[0m",
    bold: "\x1b[1m",
    cyan: "\x1b[38;5;81m",
    green: "\x1b[38;5;78m",
    red: "\x1b[38;5;203m",
    yellow: "\x1b[38;5;221m",
    gray: "\x1b[38;5;245m",
    white: "\x1b[38;5;255m"
};
const paint = (value, tone) => tone + value + UI.reset;
function compact(n) {
    if (n >= 1e9)
        return (n / 1e9).toFixed(2) + "B";
    if (n >= 1e6)
        return (n / 1e6).toFixed(2) + "M";
    if (n >= 1e3)
        return (n / 1e3).toFixed(2) + "K";
    return n.toFixed(0);
}
async function main() {
    console.log("");
    console.log(paint("  GOATX / MARKET DISCOVERY", UI.cyan + UI.bold));
    console.log(paint("  BINANCE USDⓈ-M FUTURES · USDT UNIVERSE", UI.gray));
    try {
        const [infoRes, tickerRes] = await Promise.all([
            axios_1.default.get(`${API}${binance_client_1.FUTURES_API_VERSION}/exchangeInfo`, {
                timeout: 20000
            }),
            axios_1.default.get(`${API}${binance_client_1.FUTURES_API_VERSION}/ticker/24hr`, {
                timeout: 20000
            })
        ]);
        const info = infoRes.data;
        const ticker = tickerRes.data;
        if (!Array.isArray(info.symbols) ||
            !Array.isArray(ticker)) {
            throw new Error("Invalid Binance API response");
        }
        const eligibleSymbols = new Set(info.symbols
            .filter((s) => (0, market_filter_1.isEligibleFuturesUsdt)(s))
            .map((s) => s.symbol));
        const markets = ticker
            .filter((t) => eligibleSymbols.has(t.symbol))
            .map((t) => ({
            symbol: t.symbol,
            price: Number(t.lastPrice),
            change24h: Number(t.priceChangePercent),
            quoteVolume: Number(t.quoteVolume),
            trades: Number(t.count)
        }))
            .filter((t) => Number.isFinite(t.price) &&
            Number.isFinite(t.change24h) &&
            Number.isFinite(t.quoteVolume) &&
            Number.isFinite(t.trades) &&
            t.price > 0 &&
            t.quoteVolume >= 0 &&
            t.trades >= 0)
            .sort((a, b) => b.quoteVolume - a.quoteVolume);
        const top = markets.slice(0, 20);
        const bullish = top.filter((x) => x.change24h > 0).length;
        const bearish = top.filter((x) => x.change24h < 0).length;
        console.log("  " + paint(`UNIVERSE ${markets.length} PAIRS`, UI.white + UI.bold) +
            "  " + paint("TOP 20", UI.cyan));
        console.log("  " + paint(`▲ ${bullish} BULL`, UI.green) +
            "  " + paint(`▼ ${bearish} BEAR`, UI.red));
        console.log(paint("  ──────────────────────────────", UI.gray));
        for (let i = 0; i < top.length; i++) {
            const x = top[i];
            const up = x.change24h >= 0;
            const tone = up ? UI.green : UI.red;
            const tag = up ? "UP" : "DOWN";
            const sign = x.change24h > 0 ? "+" : "";
            const symbol = x.symbol.replace(/USDT$/, "");
            console.log("  " +
                paint(tag.padEnd(4), tone) + " " +
                paint(symbol.padEnd(12), UI.white + UI.bold) +
                " " + paint((sign + x.change24h.toFixed(2) + "%").padStart(8), tone));
            console.log("       " +
                paint("VOL ", UI.gray) +
                paint("$" + compact(x.quoteVolume), UI.cyan) +
                "  " +
                paint("TRADES ", UI.gray) +
                paint(compact(x.trades), UI.white));
        }
        console.log(paint("  ──────────────────────────────", UI.gray));
        console.log("  " + paint("OBSERVATION ONLY", UI.yellow));
        console.log("  " + paint("24H MOMENTUM · NOT AN ENTRY SIGNAL", UI.gray));
        console.log("");
    }
    catch (error) {
        console.log("\n  " + paint("DISCOVERY FAILED", UI.red), error.response?.data?.msg ?? error.message);
    }
}
main();
//# sourceMappingURL=discovery.js.map