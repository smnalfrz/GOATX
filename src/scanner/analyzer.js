"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const promises_1 = require("node:fs/promises");
const theme_1 = require("../ui/theme");
const FILE = "data/snapshots/volume-radar.jsonl";
const SNAPSHOTS_REQUIRED = 3;
function validCoin(item) {
    return (typeof item.symbol === "string" &&
        Number.isFinite(item.ratio) &&
        Number.isFinite(item.currentVolume) &&
        Number.isFinite(item.averageVolume) &&
        Number.isFinite(item.priceChange) &&
        Number.isFinite(item.quoteVolume24h) &&
        Number.isFinite(item.trades24h));
}
function analyze(history) {
    const [oldest, middle, latest] = history;
    const oldMap = new Map(oldest.map(x => [x.symbol, x]));
    const middleMap = new Map(middle.map(x => [x.symbol, x]));
    const output = [];
    for (const current of latest) {
        const previous = middleMap.get(current.symbol);
        const first = oldMap.get(current.symbol);
        if (!previous || !first)
            continue;
        const volumes = [
            first.currentVolume,
            previous.currentVolume,
            current.currentVolume
        ];
        const ratios = [
            first.ratio,
            previous.ratio,
            current.ratio
        ];
        const risingVolume = volumes[0] < volumes[1] &&
            volumes[1] < volumes[2];
        const risingRatio = ratios[0] < ratios[1] &&
            ratios[1] < ratios[2];
        const activeCount = ratios.filter(x => x >= 1.5).length;
        const priceQuiet = Math.abs(current.priceChange) < 0.3;
        const pricePositive = current.priceChange > 0.3;
        const priceNegative = current.priceChange < -0.3;
        const liquidity = current.quoteVolume24h < 100000 ? "LOW" :
            current.quoteVolume24h < 1000000 ? "MEDIUM" : "HIGH";
        let status = "NORMAL";
        let score = 0;
        if (risingVolume)
            score += 3;
        if (risingRatio)
            score += 2;
        if (activeCount >= 2)
            score += 2;
        if (current.ratio >= 2)
            score += 1;
        if (current.ratio >= 3)
            score += 1;
        if (current.currentVolume >= 10000)
            score += 1;
        if (risingVolume && current.ratio >= 1.5) {
            status = "ACTIVITY RISING";
        }
        if (risingVolume &&
            current.ratio >= 1.5 &&
            priceQuiet) {
            status = "EARLY ACTIVITY";
        }
        if (priceNegative && current.ratio >= 2) {
            status = "SELL PRESSURE";
        }
        if (current.ratio >= 3 &&
            !risingVolume) {
            status = "SINGLE SPIKE";
        }
        output.push({
            symbol: current.symbol,
            status,
            score,
            ratio: current.ratio,
            volume: current.currentVolume,
            previousVolume: previous.currentVolume,
            oldestVolume: first.currentVolume,
            priceChange: current.priceChange,
            liquidity,
            quoteVolume24h: current.quoteVolume24h,
            trades24h: current.trades24h
        });
    }
    return output.sort((a, b) => b.score - a.score);
}
async function main() {
    console.log("\n" + (0, theme_1.moduleHeader)("GOATX ACTIVITY ANALYZER", "3-SNAPSHOT ACTIVITY ANALYSIS · 5M VOLUME RADAR"));
    try {
        const raw = await (0, promises_1.readFile)(FILE, "utf8");
        const lines = raw
            .split("\n")
            .map(line => line.trim())
            .filter(Boolean);
        const snapshots = lines.map((line, index) => {
            try {
                return JSON.parse(line);
            }
            catch {
                throw new Error(`Invalid JSON at snapshot line ${index + 1}`);
            }
        });
        if (snapshots.length < SNAPSHOTS_REQUIRED) {
            console.log("Not enough snapshots.");
            console.log("Available:", snapshots.length);
            console.log("Required:", SNAPSHOTS_REQUIRED);
            return;
        }
        const lastThree = snapshots
            .slice(-SNAPSHOTS_REQUIRED);
        const histories = lastThree.map(snapshot => Array.isArray(snapshot.results)
            ? snapshot.results.filter(validCoin)
            : []);
        console.log("Snapshots:", lastThree.length);
        lastThree.forEach((snapshot, index) => {
            console.log(`${index + 1}. ${snapshot.savedAt ?? "UNKNOWN"}`);
        });
        const results = analyze(histories);
        console.log("\n===== TOP ACTIVITY CANDIDATES =====\n");
        console.log((0, theme_1.table)({
            columns: [
                { header: "#", align: "right" },
                { header: "SYMBOL" },
                { header: "STATUS" },
                { header: "SCORE", align: "right" },
                { header: "VOLUME", align: "right" },
                { header: "5M", align: "right" },
                { header: "PREVIOUS", align: "right" },
                { header: "PRICE", align: "right" },
                { header: "LIQUIDITY" },
            ],
            rows: results.slice(0, 30).map((item, index) => [
                String(index + 1).padStart(2, "0"),
                item.symbol,
                item.status,
                String(item.score),
                (0, theme_1.ratioColored)("x" + item.ratio.toFixed(2), item.ratio),
                "$" + item.volume.toFixed(0),
                "$" + item.previousVolume.toFixed(0),
                (0, theme_1.changeColored)(item.priceChange.toFixed(2) + "%", item.priceChange),
                item.liquidity,
            ]),
        }));
        const early = results.filter(item => item.status === "EARLY ACTIVITY");
        const selling = results.filter(item => item.status === "SELL PRESSURE");
        const spikes = results.filter(item => item.status === "SINGLE SPIKE");
        console.log("\n===== ANALYSIS SUMMARY =====");
        console.log("Comparable pairs:", results.length);
        console.log("Early activity:", early.length);
        console.log("Sell pressure:", selling.length);
        console.log("Single spikes:", spikes.length);
        console.log("\nIMPORTANT:");
        console.log("This is historical activity analysis.");
        console.log("It does not confirm buying or accumulation.");
        console.log("It is NOT a price prediction or trade signal.");
    }
    catch (error) {
        console.log("\nANALYZER FAILED:", error.message);
    }
}
main();
//# sourceMappingURL=analyzer.js.map