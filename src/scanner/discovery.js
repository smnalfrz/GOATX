"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const axios_1 = __importDefault(require("axios"));
const binance_client_1 = require("../binance-client");
const market_filter_1 = require("./market-filter");
const theme_1 = require("../ui/theme");
const API = binance_client_1.BINANCE_API;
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
    console.log((0, theme_1.moduleHeader)("GOATX / MARKET DISCOVERY", "BINANCE USDⓈ-M FUTURES · USDT UNIVERSE"));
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
        console.log("  " + (0, theme_1.bold)(`UNIVERSE ${markets.length} PAIRS`) +
            "  " + (0, theme_1.accent)("TOP 20"));
        console.log("  " + (0, theme_1.green)(`▲ ${bullish} BULL`) +
            "  " + (0, theme_1.red)(`▼ ${bearish} BEAR`));
        console.log((0, theme_1.dim)("  ──────────────────────────────"));
        const rows = top.map((x, i) => {
            const up = x.change24h >= 0;
            const sign = x.change24h > 0 ? "+" : "";
            const symbol = x.symbol.replace(/USDT$/, "");
            return [
                String(i + 1).padStart(2, "0"),
                (0, theme_1.bold)(symbol),
                up ? (0, theme_1.green)("UP") : (0, theme_1.red)("DOWN"),
                (0, theme_1.changeColored)(sign + x.change24h.toFixed(2) + "%", x.change24h),
                "$" + compact(x.quoteVolume),
                compact(x.trades),
            ];
        });
        console.log((0, theme_1.table)({
            columns: [
                { header: "#", align: "right" },
                { header: "SYMBOL" },
                { header: "DIR" },
                { header: "PRICE CHG", align: "right" },
                { header: "VOL 24H", align: "right" },
                { header: "TRADES", align: "right" },
            ],
            rows,
        }));
        console.log((0, theme_1.dim)("  ──────────────────────────────"));
        console.log("  " + (0, theme_1.yellow)("OBSERVATION ONLY"));
        console.log("  " + (0, theme_1.dim)("24H MOMENTUM · NOT AN ENTRY SIGNAL"));
        console.log("");
    }
    catch (error) {
        console.log("\n  " + (0, theme_1.red)("DISCOVERY FAILED"), error.response?.data?.msg ?? error.message);
    }
}
main();
//# sourceMappingURL=discovery.js.map