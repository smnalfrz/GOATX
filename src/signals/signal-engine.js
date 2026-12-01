"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const fs = __importStar(require("node:fs"));
const path = __importStar(require("node:path"));
const axios_1 = __importDefault(require("axios"));
const binance_client_1 = require("../binance-client");
const DIR = path.resolve("data/snapshots");
const OUT = path.join(DIR, "signal-events.jsonl");
const MAX_AGE = 5 * 60 * 1000;
const MIN_TRADES = 20;
const MIN_SCORE = 65;
const MIN_DIRECTION = 15;
const MIN_VOLUME_RATIO = 1.5;
const MIN_PERSISTENCE = 30;
function latest(file) {
    try {
        const lines = fs.readFileSync(path.join(DIR, file), "utf8")
            .trim().split(/\r?\n/).filter(Boolean);
        return lines.length ? JSON.parse(lines[lines.length - 1]) : null;
    }
    catch {
        return null;
    }
}
function age(value) {
    const n = typeof value === "number" ? value : Date.parse(value);
    return Number.isFinite(n) ? Math.max(0, Date.now() - n) : Infinity;
}
function finite(value) {
    return typeof value === "number" && Number.isFinite(value);
}
function index(rows) {
    return new Map((rows || []).map(x => [x.symbol, x]));
}
function wallPersistence(row, side) {
    const walls = side === "bid" ? row?.bidWalls : row?.askWalls;
    if (!Array.isArray(walls))
        return 0;
    return walls.reduce((best, wall) => {
        const seconds = finite(wall.persistenceSeconds) ? wall.persistenceSeconds : 0;
        const observations = finite(wall.consecutiveObservations) ? wall.consecutiveObservations : 0;
        // One-shot mode: a single observation counts as persistent if the wall was seen.
        // consecutiveObservations >= 2 is impossible without a continuous cycle.
        return observations >= 1 ? Math.max(best, seconds) : best;
    }, 0);
}
function allDataAvailableAndValid(symbol, t, v, b, p, r, c) {
    if (!t || !v || !b || !p || !r)
        return false;
    if (t.complete !== true)
        return false;
    if (v.complete !== true)
        return false;
    if (!finite(t.trades) || t.trades < MIN_TRADES)
        return false;
    if (!finite(v.trades) || v.trades < MIN_TRADES)
        return false;
    const required = [
        c.confluenceScore, c.directionalIndex,
        v.ratio, t.buyRatio, t.net, v.deltaPercent, b.imbalance1
    ];
    return required.every(finite);
}
async function fetchEntryPrices(symbols) {
    const result = new Map();
    if (!symbols.length)
        return result;
    try {
        const response = await axios_1.default.get(`${binance_client_1.BINANCE_API}${binance_client_1.FUTURES_API_VERSION}/ticker/price`, { timeout: 20000 });
        if (!Array.isArray(response.data)) {
            return result;
        }
        const observedAt = Date.now();
        for (const row of response.data) {
            if (typeof row.symbol !== "string")
                continue;
            const price = Number(row.price);
            if (symbols.includes(row.symbol) && Number.isFinite(price) && price > 0) {
                result.set(row.symbol, { price, observedAt });
            }
        }
    }
    catch {
        // Leave missing prices out; callers must handle absence.
    }
    return result;
}
async function main() {
    const confluence = latest("market-confluence.jsonl");
    const trades = latest("trade-flow.jsonl");
    const cvd = latest("cvd-absorption.jsonl");
    const book = latest("orderbook-intelligence.jsonl");
    const persistence = latest("orderbook-persistence.jsonl");
    const radar = latest("volume-radar.jsonl");
    const required = { confluence, trades, cvd, book, persistence, radar };
    const missing = Object.entries(required).filter(([, v]) => !v).map(([k]) => k);
    if (missing.length) {
        console.log("SIGNAL ENGINE: REJECT");
        console.log("Missing snapshots:", missing.join(", "));
        process.exitCode = 1;
        return;
    }
    const freshness = [
        ["confluence", age(confluence.generatedAt)],
        ["trade-flow", age(trades.generatedAt)],
        ["cvd", age(cvd.generatedAt)],
        ["orderbook", age(book.capturedAt)],
        ["persistence", age(persistence.capturedAt)],
        ["radar", age(radar.savedAt || radar.scanStartedAt)]
    ];
    const stale = freshness.filter(([, ms]) => typeof ms !== "number" || !Number.isFinite(ms) || ms > MAX_AGE);
    const sourceAges = confluence.source?.agesMs || {};
    const staleSources = Object.entries(sourceAges)
        .filter(([, ms]) => !finite(ms) || ms > MAX_AGE)
        .map(([name]) => name);
    if (stale.length || staleSources.length) {
        console.log("SIGNAL ENGINE: REJECT — STALE DATA");
        for (const [name, ms] of stale) {
            console.log(`  ${name}: ${finite(ms) ? Math.round(ms / 1000) + "s old" : "UNKNOWN"}`);
        }
        if (staleSources.length)
            console.log("  Stale confluence sources:", staleSources.join(", "));
        process.exitCode = 1;
        return;
    }
    const tradeMap = index(trades.results || []);
    const cvdMap = index(cvd.results || []);
    const bookMap = index(book.results || []);
    const persistenceMap = index(persistence.results || []);
    const radarMap = index(radar.results || []);
    const results = [];
    const candidates = confluence.results || [];
    const symbols = candidates.map((c) => c.symbol).filter((s) => typeof s === "string");
    const entryPrices = await fetchEntryPrices(symbols);
    for (const c of candidates) {
        const symbol = c.symbol;
        const t = tradeMap.get(symbol);
        const v = cvdMap.get(symbol);
        const b = bookMap.get(symbol);
        const p = persistenceMap.get(symbol);
        const r = radarMap.get(symbol);
        const reasons = [];
        const rejects = [];
        if (!t || !v || !b || !p || !r) {
            rejects.push("MISSING_SYMBOL_SOURCE");
        }
        if (t?.complete !== true)
            rejects.push("TRADE_FLOW_INCOMPLETE");
        if (v?.complete !== true)
            rejects.push("CVD_INCOMPLETE");
        const tradeCount = t?.trades;
        const cvdCount = v?.trades;
        if (!finite(tradeCount) || tradeCount < MIN_TRADES)
            rejects.push("TRADE_SAMPLE_BELOW_20");
        if (!finite(cvdCount) || cvdCount < MIN_TRADES)
            rejects.push("CVD_SAMPLE_BELOW_20");
        const score = c.confluenceScore;
        const direction = c.directionalIndex;
        const volumeRatio = v?.ratio ?? r?.ratio ?? c.evidence?.volumeRatio;
        const buyRatio = t?.buyRatio;
        const net = t?.net;
        const cvdDelta = v?.deltaPercent;
        const imbalance = b?.imbalance1;
        const spread = b?.spreadBps;
        if (![score, direction, volumeRatio, buyRatio, net, cvdDelta, imbalance].every(finite)) {
            rejects.push("NON_FINITE_MEASUREMENT");
        }
        if (rejects.length) {
            results.push({
                symbol, decision: "REJECT", reasons: [...new Set(rejects)],
                generatedAt: confluence.generatedAt
            });
            continue;
        }
        const dataQuality = allDataAvailableAndValid(symbol, t, v, b, p, r, c)
            ? "COMPLETE"
            : "INCOMPLETE";
        if (score < MIN_SCORE)
            reasons.push("CONFLUENCE_BELOW_65");
        if (volumeRatio < MIN_VOLUME_RATIO)
            reasons.push("VOLUME_ANOMALY_BELOW_1.5X");
        if (tradeCount < MIN_TRADES || cvdCount < MIN_TRADES)
            reasons.push("INSUFFICIENT_TRADE_SAMPLE");
        const bidPersistence = wallPersistence(p, "bid");
        const askPersistence = wallPersistence(p, "ask");
        const buyFlow = buyRatio >= 0.52 && net > 0;
        const sellFlow = buyRatio <= 0.48 && net < 0;
        const positiveCvd = cvdDelta > 0;
        const negativeCvd = cvdDelta < 0;
        const bidSupport = imbalance > 0;
        const askPressure = imbalance < 0;
        const volumeConfirmed = volumeRatio >= 1.2;
        const buyChecks = {
            confluence: score >= 55,
            direction: direction >= 8,
            volume: volumeConfirmed,
            aggressiveBuying: buyFlow,
            positiveCvd,
            bidSupport,
            persistentBid: bidPersistence > 0
        };
        const sellChecks = {
            confluence: score >= 55,
            direction: direction <= -8,
            volume: volumeConfirmed,
            aggressiveSelling: sellFlow,
            negativeCvd,
            askPressure,
            persistentAsk: askPersistence > 0
        };
        const flowState = buyRatio >= 0.58 && net > 0 ? "AGGRESSIVE BUY" :
            buyRatio <= 0.42 && net < 0 ? "AGGRESSIVE SELL" :
                buyRatio > 0.50 && net > 0 ? "BUY LEAN" :
                    buyRatio < 0.50 && net < 0 ? "SELL LEAN" :
                        "BALANCED";
        const buyConfirmations = [
            buyFlow, positiveCvd, bidSupport, volumeConfirmed,
            bidPersistence > 0, score >= 55, direction >= 8
        ].filter(Boolean).length;
        const sellConfirmations = [
            sellFlow, negativeCvd, askPressure, volumeConfirmed,
            askPersistence > 0, score >= 55, direction <= -8
        ].filter(Boolean).length;
        const buyConflicts = [sellFlow, negativeCvd, askPressure].filter(Boolean).length;
        const sellConflicts = [buyFlow, positiveCvd, bidSupport].filter(Boolean).length;
        let decision = "WAIT";
        let signalTier = "WAIT";
        if (buyConfirmations >= 4 && buyConflicts <= 1 && score >= 55 && direction >= 8) {
            decision = "BUY WATCH";
            signalTier = score >= 70 && direction >= 25 && buyConfirmations >= 6 && buyConflicts === 0
                ? "STRONG BUY"
                : buyConfirmations >= 5 ? "BUY" : "EARLY BUY";
        }
        else if (sellConfirmations >= 4 && sellConflicts <= 1 && score >= 55 && direction <= -8) {
            decision = "SELL WATCH";
            signalTier = score >= 70 && direction <= -25 && sellConfirmations >= 6 && sellConflicts === 0
                ? "STRONG SELL"
                : sellConfirmations >= 5 ? "SELL" : "EARLY SELL";
        }
        const failedChecks = decision === "BUY WATCH" || decision === "SELL WATCH"
            ? []
            : [
                ...Object.entries(buyChecks).filter(([, ok]) => !ok).map(([k]) => `BUY_${k.toUpperCase()}_NOT_CONFIRMED`),
                ...Object.entries(sellChecks).filter(([, ok]) => !ok).map(([k]) => `SELL_${k.toUpperCase()}_NOT_CONFIRMED`)
            ];
        const entry = entryPrices.get(symbol);
        results.push({
            symbol,
            decision,
            signalTier,
            buyConfirmations,
            sellConfirmations,
            flowState,
            confluenceScore: score,
            directionalIndex: direction,
            volumeRatio,
            buyRatio,
            tradeNet: net,
            cvdDeltaPercent: cvdDelta,
            orderbookImbalance1: imbalance,
            spreadBps: finite(spread) ? spread : null,
            bidPersistenceSeconds: bidPersistence,
            askPersistenceSeconds: askPersistence,
            tradeCount,
            cvdTradeCount: cvdCount,
            dataQuality,
            checks: { buy: buyChecks, sell: sellChecks },
            reasons: decision === "WAIT" ? failedChecks : ["ALL_REQUIRED_CHECKS_PASSED"],
            generatedAt: confluence.generatedAt,
            entryPrice: entry ? entry.price : null,
            entryObservedAt: entry ? entry.observedAt : null,
            entrySource: entry ? "BINANCE_USD_S_M_FUTURES_TICKER_PRICE" : null
        });
    }
    const counts = {
        buy: results.filter(x => x.decision === "BUY WATCH").length,
        sell: results.filter(x => x.decision === "SELL WATCH").length,
        wait: results.filter(x => x.decision === "WAIT").length,
        reject: results.filter(x => x.decision === "REJECT").length
    };
    const eventId = `${confluence.generatedAt}:SIGNAL_ENGINE_V1`;
    let alreadySaved = false;
    try {
        alreadySaved = fs.readFileSync(OUT, "utf8").split(/\r?\n/)
            .filter(Boolean)
            .some(line => {
            try {
                return JSON.parse(line).id === eventId;
            }
            catch {
                return false;
            }
        });
    }
    catch {
        alreadySaved = false;
    }
    if (!alreadySaved) {
        fs.mkdirSync(DIR, { recursive: true });
        fs.appendFileSync(OUT, JSON.stringify({
            type: "SIGNAL_BATCH",
            id: eventId,
            generatedAt: new Date(Date.now()).toISOString(),
            sourceSnapshot: confluence.generatedAt,
            methodology: "RULE_BASED_CONFIRMATION_V1",
            probabilityModel: false,
            executionEnabled: false,
            counts,
            results
        }) + "\n");
    }
    console.log("");
    console.log(paint("  GOATX / SIGNAL REPORT", UI.cyan + UI.bold));
    console.log("  " + paint("BUY " + counts.buy, UI.green) +
        "  " + paint("SELL " + counts.sell, UI.red) +
        "  " + paint("WAIT " + counts.wait, UI.yellow) +
        "  " + paint("REJ " + counts.reject, UI.gray));
    console.log(paint("  ──────────────────────────────", UI.gray));
    for (const x of results) {
        const scoreText = finite(x.confluenceScore)
            ? x.confluenceScore.toFixed(2) : "—";
        const tag = x.decision === "BUY WATCH" ? "BUY"
            : x.decision === "SELL WATCH" ? "SELL"
                : x.decision === "WAIT" ? "WAIT" : "REJ";
        const tone = tag === "BUY" ? UI.green
            : tag === "SELL" ? UI.red
                : tag === "WAIT" ? UI.yellow : UI.gray;
        console.log("  " + paint(tag.padEnd(4), tone) +
            " " + paint(String(x.symbol).slice(0, 12).padEnd(12), UI.white + UI.bold) +
            " " + paint(scoreText.padStart(6), UI.cyan));
        if (x.flowState) {
            const flowTone = x.flowState.includes("BUY") ? UI.green
                : x.flowState.includes("SELL") ? UI.red : UI.gray;
            console.log("       " + paint("FLOW ", UI.gray) +
                paint(x.flowState, flowTone));
        }
        if (x.entryPrice) {
            console.log("       " + paint("ENTRY ", UI.gray) +
                paint(String(x.entryPrice), UI.white) +
                paint(" @ " + new Date(x.entryObservedAt || 0).toISOString(), UI.gray));
        }
        if (tag === "WAIT" || tag === "REJ") {
            const all = [...new Set((x.reasons || []).map(compactReason))];
            const shown = all.slice(0, 2);
            if (shown.length) {
                const extra = all.length > 2 ? "  +" + (all.length - 2) : "";
                console.log("       " + paint(shown.join(" / ") + extra, UI.gray));
            }
        }
    }
    console.log(paint("  ──────────────────────────────", UI.gray));
    console.log("  Snapshot saved.");
    console.log("  " + paint("OBSERVATION ONLY", UI.yellow));
}
function compactReason(reason) {
    return reason
        .replace(/_NOT_CONFIRMED$/, "")
        .replace(/_/g, " ")
        .toLowerCase();
}
const UI = {
    reset: "\x1b[0m",
    bold: "\x1b[1m",
    dim: "\x1b[2m",
    cyan: "\x1b[38;5;51m",
    blue: "\x1b[38;5;39m",
    green: "\x1b[38;5;48m",
    red: "\x1b[38;5;203m",
    yellow: "\x1b[38;5;220m",
    gray: "\x1b[38;5;245m",
    white: "\x1b[38;5;255m",
    purple: "\x1b[38;5;141m",
    dark: "\x1b[38;5;240m"
};
const paint = (value, tone) => tone + value + UI.reset;
main().catch(error => {
    console.error("SIGNAL ENGINE ERROR:", error.message);
    process.exitCode = 1;
});
//# sourceMappingURL=signal-engine.js.map