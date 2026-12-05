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
Object.defineProperty(exports, "__esModule", { value: true });
const fs = __importStar(require("node:fs"));
const theme_1 = require("../ui/theme");
const SNAPSHOT_DIR = "data/snapshots";
const OUTPUT_FILE = `${SNAPSHOT_DIR}/market-confluence.jsonl`;
const MAX_AGE_MS = 15 * 60 * 1000;
const MAX_FUTURE_MS = 60 * 1000;
function readLatest(file) {
    const path = `${SNAPSHOT_DIR}/${file}`;
    if (!fs.existsSync(path)) {
        throw new Error(`Snapshot not found: ${path}`);
    }
    const lines = fs.readFileSync(path, "utf8")
        .split("\n")
        .map(line => line.trim())
        .filter(Boolean);
    if (!lines.length) {
        throw new Error(`Snapshot is empty: ${file}`);
    }
    return JSON.parse(lines[lines.length - 1]);
}
function timestamp(value) {
    if (typeof value === "number" && Number.isFinite(value)) {
        return value;
    }
    if (typeof value === "string") {
        const parsed = Date.parse(value);
        return Number.isFinite(parsed) ? parsed : NaN;
    }
    return NaN;
}
function validateAge(name, value, now, maxAge = MAX_AGE_MS) {
    const time = timestamp(value);
    if (!Number.isFinite(time)) {
        throw new Error(`${name}: invalid timestamp`);
    }
    const age = now - time;
    if (age < -MAX_FUTURE_MS) {
        throw new Error(`${name}: timestamp is in the future`);
    }
    if (age > maxAge) {
        throw new Error(`${name}: stale snapshot (${Math.round(age / 1000)}s old)`);
    }
    return age;
}
function finite(value) {
    return typeof value === "number" && Number.isFinite(value);
}
function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
}
function round(value, decimals = 2) {
    const factor = Math.pow(10, decimals);
    return Math.round(value * factor) / factor;
}
function mapSignedToScore(value, maxScore) {
    return clamp(((clamp(value, -100, 100) + 100) / 200) * maxScore, 0, maxScore);
}
function getRows(snapshot, name) {
    if (!Array.isArray(snapshot.results)) {
        throw new Error(`${name}: results is not an array`);
    }
    return snapshot.results;
}
function indexBySymbol(rows) {
    const map = new Map();
    for (const row of rows) {
        if (row && typeof row.symbol === "string") {
            map.set(row.symbol, row);
        }
    }
    return map;
}
function getActivityScore(ratio) {
    if (!finite(ratio) || ratio <= 0)
        return 0;
    // Logarithmic scaling prevents extreme volume ratios
    // from dominating the entire score.
    const normalized = Math.log1p(ratio) / Math.log1p(50);
    return clamp(normalized, 0, 1) * 20;
}
function getLiquidityQuality(quoteVolume24h, spreadBps) {
    let volumePoints = 0;
    if (quoteVolume24h >= 10_000_000)
        volumePoints = 6;
    else if (quoteVolume24h >= 2_000_000)
        volumePoints = 5;
    else if (quoteVolume24h >= 500_000)
        volumePoints = 3;
    else if (quoteVolume24h >= 100_000)
        volumePoints = 1;
    let spreadPoints = 0;
    if (spreadBps <= 5)
        spreadPoints = 4;
    else if (spreadBps <= 10)
        spreadPoints = 3;
    else if (spreadBps <= 25)
        spreadPoints = 2;
    else if (spreadBps <= 50)
        spreadPoints = 1;
    return volumePoints + spreadPoints;
}
function getWallStats(persistence) {
    const bids = Array.isArray(persistence.bidWalls)
        ? persistence.bidWalls
        : [];
    const asks = Array.isArray(persistence.askWalls)
        ? persistence.askWalls
        : [];
    const validBids = bids.filter((wall) => finite(wall.persistenceSeconds) &&
        wall.persistenceSeconds >= 0);
    const validAsks = asks.filter((wall) => finite(wall.persistenceSeconds) &&
        wall.persistenceSeconds >= 0);
    const bidAverageSeconds = validBids.length
        ? validBids.reduce((sum, wall) => sum + wall.persistenceSeconds, 0) / validBids.length
        : 0;
    const askAverageSeconds = validAsks.length
        ? validAsks.reduce((sum, wall) => sum + wall.persistenceSeconds, 0) / validAsks.length
        : 0;
    const totalWalls = validBids.length + validAsks.length;
    const wallBalance = totalWalls
        ? ((validBids.length - validAsks.length) / totalWalls) * 100
        : 0;
    const averagePersistence = totalWalls
        ? (bidAverageSeconds * validBids.length +
            askAverageSeconds * validAsks.length) / totalWalls
        : 0;
    return {
        bidCount: validBids.length,
        askCount: validAsks.length,
        bidAverageSeconds: round(bidAverageSeconds),
        askAverageSeconds: round(askAverageSeconds),
        wallBalance: round(wallBalance),
        persistenceFactor: clamp(averagePersistence / 180, 0, 1)
    };
}
function main() {
    const now = Date.now();
    console.log("");
    console.log((0, theme_1.moduleHeader)("GOATX MARKET CONFLUENCE V1"));
    const radar = readLatest("volume-radar.jsonl");
    const flow = readLatest("trade-flow.jsonl");
    const cvd = readLatest("cvd-absorption.jsonl");
    const book = readLatest("orderbook-intelligence.jsonl");
    const persistence = readLatest("orderbook-persistence.jsonl");
    const coordinator = readLatest("candidate-coordination.jsonl");
    // Validate snapshot freshness.
    const ages = {
        coordinator: validateAge("Coordinator", coordinator.serverTime, now),
        radar: validateAge("Radar", radar.savedAt, now),
        tradeFlow: validateAge("Trade Flow", flow.generatedAt, now),
        cvd: validateAge("CVD", cvd.generatedAt, now),
        orderbook: validateAge("Order Book", book.capturedAt, now),
        persistence: validateAge("Persistence", persistence.capturedAt, now)
    };
    // Coordinator integrity and exact Radar source identity.
    if (coordinator.version !== "CANDIDATE_COORDINATION_V1" ||
        !Number.isFinite(coordinator.serverTime) ||
        !Number.isFinite(coordinator.radarSnapshotTime) ||
        !Array.isArray(coordinator.candidates) ||
        coordinator.candidateCount !== coordinator.candidates.length ||
        coordinator.candidateCount < 1 ||
        coordinator.candidateCount > 20) {
        throw new Error("Invalid Candidate Coordinator snapshot");
    }
    const expectedSymbols = coordinator.candidates.map((item) => item.symbol);
    const expectedSet = new Set(expectedSymbols);
    if (expectedSymbols.some((symbol) => typeof symbol !== "string" || !symbol.endsWith("USDT")) ||
        expectedSet.size !== expectedSymbols.length) {
        throw new Error("Coordinator symbols are invalid or duplicated");
    }
    const radarServerTime = timestamp(radar.serverTime);
    if (!Number.isFinite(radarServerTime) ||
        coordinator.radarSnapshotTime !== radarServerTime) {
        throw new Error("Coordinator does not reference the exact Radar snapshot");
    }
    // Every downstream module must reference this exact Coordinator and Radar batch.
    for (const [name, source] of [
        ["Trade Flow", flow],
        ["CVD", cvd],
        ["Order Book", book],
        ["Persistence", persistence]
    ]) {
        if (source.coordinatorSnapshotTime !== coordinator.serverTime ||
            source.radarSnapshotTime !== coordinator.radarSnapshotTime) {
            throw new Error(name + " belongs to a different Coordinator/Radar batch");
        }
    }
    // Candle alignment is mandatory for candle-based sources.
    const candleOpen = radar.candleOpenTime;
    const candleClose = radar.candleCloseTime;
    if (flow.candleOpenTime !== candleOpen ||
        flow.candleCloseTime !== candleClose) {
        throw new Error("Trade Flow candle does not match Radar");
    }
    if (cvd.candleOpenTime !== candleOpen ||
        cvd.candleCloseTime !== candleClose) {
        throw new Error("CVD candle does not match Radar");
    }
    if (book.radarCandleOpenTime !== candleOpen ||
        book.radarCandleCloseTime !== candleClose) {
        throw new Error("Order Book source candle does not match Radar");
    }
    if (persistence.candleOpenTime !== candleOpen ||
        persistence.candleCloseTime !== candleClose) {
        throw new Error("Persistence candle does not match Radar");
    }
    if (flow.failed > 0 ||
        cvd.failed > 0 ||
        book.failed > 0 ||
        persistence.failed > 0) {
        throw new Error("One or more source snapshots contain failures");
    }
    const radarRows = getRows(radar, "Radar");
    const flowRows = getRows(flow, "Trade Flow");
    const cvdRows = getRows(cvd, "CVD");
    const bookRows = getRows(book, "Order Book");
    const persistenceRows = getRows(persistence, "Persistence");
    function assertExactSymbols(name, rows) {
        const symbols = rows.map(row => row.symbol);
        const actualSet = new Set(symbols);
        if (symbols.length !== expectedSymbols.length ||
            actualSet.size !== symbols.length ||
            expectedSymbols.some((symbol) => !actualSet.has(symbol))) {
            throw new Error(name + " candidate symbols do not exactly match Coordinator");
        }
    }
    assertExactSymbols("Trade Flow", flowRows);
    assertExactSymbols("CVD", cvdRows);
    assertExactSymbols("Order Book", bookRows);
    assertExactSymbols("Persistence", persistenceRows);
    const radarMap = indexBySymbol(radarRows);
    const cvdMap = indexBySymbol(cvdRows);
    const bookMap = indexBySymbol(bookRows);
    const persistenceMap = indexBySymbol(persistenceRows);
    for (const symbol of expectedSymbols) {
        if (!radarMap.has(symbol)) {
            throw new Error("Coordinator candidate missing from Radar: " + symbol);
        }
    }
    const results = [];
    let missingSources = 0;
    let rejectedData = 0;
    const insufficientSample = [];
    for (const trade of flowRows) {
        const symbol = trade.symbol;
        if (!symbol)
            continue;
        const volume = radarMap.get(symbol);
        const cvdRow = cvdMap.get(symbol);
        const bookRow = bookMap.get(symbol);
        const persistRow = persistenceMap.get(symbol);
        if (!volume || !cvdRow || !bookRow || !persistRow) {
            missingSources++;
            continue;
        }
        // Never manufacture a score from incomplete measurements.
        if (trade.complete !== true ||
            cvdRow.complete !== true ||
            !finite(volume.ratio) ||
            !finite(trade.buyRatio) ||
            !finite(cvdRow.deltaPercent) ||
            !finite(bookRow.imbalance1) ||
            !finite(persistRow.imbalance1) ||
            !finite(bookRow.spreadBps) ||
            !finite(volume.quoteVolume24h)) {
            rejectedData++;
            continue;
        }
        if (!finite(trade.trades) ||
            trade.trades < 20 ||
            !finite(cvdRow.trades) ||
            cvdRow.trades < 20) {
            const reasons = [];
            if (!finite(trade.trades))
                reasons.push("TRADE_FLOW_TRADES_UNKNOWN");
            else if (trade.trades < 20)
                reasons.push("TRADE_FLOW_BELOW_20");
            if (!finite(cvdRow.trades))
                reasons.push("CVD_TRADES_UNKNOWN");
            else if (cvdRow.trades < 20)
                reasons.push("CVD_BELOW_20");
            insufficientSample.push({
                symbol,
                status: "LOW_ACTIVITY",
                dataQuality: "INSUFFICIENT_SAMPLE",
                tradeFlowTrades: finite(trade.trades) ? trade.trades : null,
                cvdTrades: finite(cvdRow.trades) ? cvdRow.trades : null,
                requiredTrades: 20,
                reasons
            });
            rejectedData++;
            continue;
        }
        if (!Array.isArray(persistRow.bidWalls) ||
            !Array.isArray(persistRow.askWalls)) {
            rejectedData++;
            continue;
        }
        const activityScore = getActivityScore(volume.ratio);
        // Directional components are mapped to their own score ranges.
        const tradeDirection = clamp((trade.buyRatio - 0.5) * 200, -100, 100);
        const tradeScore = mapSignedToScore(tradeDirection, 25);
        const cvdScore = mapSignedToScore(cvdRow.deltaPercent, 20);
        const bookScore = mapSignedToScore(bookRow.imbalance1, 15);
        const walls = getWallStats(persistRow);
        // Persistence is supporting evidence only.
        // A wall that has not persisted long receives less influence.
        const persistenceDirection = (persistRow.imbalance1 * 0.6 +
            walls.wallBalance * 0.4);
        const persistenceScore = 5 +
            (clamp(persistenceDirection, -100, 100) / 100) * 5 * walls.persistenceFactor;
        const qualityScore = getLiquidityQuality(volume.quoteVolume24h, bookRow.spreadBps);
        const totalScore = clamp(activityScore +
            tradeScore +
            cvdScore +
            bookScore +
            persistenceScore +
            qualityScore, 0, 100);
        // Directional consensus excludes volume activity and liquidity quality.
        const directionalIndex = (tradeDirection * 0.35 +
            cvdRow.deltaPercent * 0.30 +
            bookRow.imbalance1 * 0.20 +
            persistenceDirection *
                walls.persistenceFactor * 0.15);
        let bias = "MIXED";
        if (directionalIndex >= 15) {
            bias = "BULLISH BIAS";
        }
        else if (directionalIndex <= -15) {
            bias = "BEARISH BIAS";
        }
        const warnings = [];
        if (volume.quoteVolume24h < 500_000) {
            warnings.push("LOW_24H_LIQUIDITY");
        }
        if (bookRow.spreadBps > 25) {
            warnings.push("WIDE_SPREAD");
        }
        if (bookRow.liquidity === "THIN") {
            warnings.push("THIN_ORDERBOOK");
        }
        if (bookRow.liquidity === "VERY THIN") {
            warnings.push("VERY_THIN_ORDERBOOK");
        }
        if (cvdRow.classification?.includes("ABSORPTION")) {
            warnings.push("ABSORPTION_CANDIDATE");
        }
        if (Math.sign(tradeDirection) !==
            Math.sign(cvdRow.deltaPercent)) {
            warnings.push("TRADE_FLOW_CVD_CONFLICT");
        }
        if (Math.sign(bookRow.imbalance1) !==
            Math.sign(tradeDirection)) {
            warnings.push("ORDERBOOK_FLOW_CONFLICT");
        }
        results.push({
            symbol,
            confluenceScore: round(totalScore),
            activityScore: round(activityScore),
            directionalIndex: round(directionalIndex),
            bias,
            components: {
                volume: round(activityScore),
                tradeFlow: round(tradeScore),
                cvd: round(cvdScore),
                orderbook: round(bookScore),
                persistence: round(persistenceScore),
                liquidityQuality: round(qualityScore)
            },
            evidence: {
                volumeRatio: round(volume.ratio, 2),
                buyRatio: round(trade.buyRatio * 100, 2),
                tradeNet: round(trade.net, 2),
                cvd: round(cvdRow.cvd, 2),
                cvdDeltaPercent: round(cvdRow.deltaPercent, 2),
                cvdClassification: cvdRow.classification,
                orderbookImbalance: round(bookRow.imbalance1, 2),
                persistenceImbalance: round(persistRow.imbalance1, 2),
                spreadBps: round(bookRow.spreadBps, 2),
                quoteVolume24h: round(volume.quoteVolume24h, 2),
                liquidity: bookRow.liquidity
            },
            persistence: {
                bidWalls: walls.bidCount,
                askWalls: walls.askCount,
                bidAverageSeconds: walls.bidAverageSeconds,
                askAverageSeconds: walls.askAverageSeconds,
                wallBalance: walls.wallBalance,
                persistenceFactor: round(walls.persistenceFactor, 2)
            },
            warnings,
            // dataQuality is COMPLETE only when every required measurement is
            // present and finite. All required fields have been validated above;
            // if any is missing or non-finite the row never reaches this point.
            dataQuality: finite(totalScore) &&
                finite(directionalIndex) &&
                finite(volume.ratio) &&
                finite(trade.buyRatio) &&
                finite(trade.net) &&
                finite(cvdRow.deltaPercent) &&
                finite(bookRow.imbalance1) &&
                finite(persistRow.imbalance1) &&
                finite(bookRow.spreadBps) &&
                finite(volume.quoteVolume24h) &&
                finite(trade.trades) &&
                trade.trades >= 20 &&
                finite(cvdRow.trades) &&
                cvdRow.trades >= 20
                ? "COMPLETE"
                : "INCOMPLETE",
            status: "OBSERVATION ONLY - NOT A TRADE SIGNAL"
        });
    }
    results.sort((a, b) => b.confluenceScore - a.confluenceScore);
    const output = {
        version: "MARKET_CONFLUENCE_V1",
        generatedAt: new Date(now).toISOString(),
        source: {
            candleOpenTime: candleOpen,
            candleCloseTime: candleClose,
            coordinatorSnapshotTime: coordinator.serverTime,
            radarSnapshotTime: coordinator.radarSnapshotTime,
            coordinatorCandidates: coordinator.candidateCount,
            agesMs: ages,
            radarUniverse: radar.universe,
            tradeFlowCandidates: flowRows.length,
            cvdCandidates: cvdRows.length,
            orderbookCandidates: bookRows.length,
            persistenceCandidates: persistenceRows.length
        },
        analyzed: results.length,
        missingSources,
        rejectedData,
        insufficientSample,
        methodology: {
            scoreRange: "0-100",
            directionalThreshold: 15,
            probabilityModel: false,
            status: "HEURISTIC - NOT BACKTEST VALIDATED"
        },
        results
    };
    fs.mkdirSync(SNAPSHOT_DIR, { recursive: true });
    fs.appendFileSync(OUTPUT_FILE, JSON.stringify(output) + "\n");
    console.log("");
    console.log((0, theme_1.bold)("SOURCE VALIDATION"));
    console.log("Radar age:", Math.round(ages.radar / 1000), "sec");
    console.log("Trade Flow age:", Math.round(ages.tradeFlow / 1000), "sec");
    console.log("CVD age:", Math.round(ages.cvd / 1000), "sec");
    console.log("Order Book age:", Math.round(ages.orderbook / 1000), "sec");
    console.log("Persistence age:", Math.round(ages.persistence / 1000), "sec");
    console.log("");
    console.log((0, theme_1.bold)("CONFLUENCE RESULTS"));
    console.log("Analyzed:", results.length);
    console.log("Missing sources:", missingSources);
    console.log("Rejected data:", rejectedData);
    console.log("Insufficient sample:", insufficientSample.length);
    console.log("");
    console.log((0, theme_1.bold)("TOP 15 CANDIDATES"));
    const topCandidates = results.slice(0, 15);
    console.log((0, theme_1.table)({
        columns: [
            { header: "SYMBOL" },
            { header: "SCORE", align: "right" },
            { header: "BIAS" },
            { header: "DIRECTION", align: "right" },
            { header: "VOLUME", align: "right" },
            { header: "BUY", align: "right" },
        ],
        rows: topCandidates.map((row) => {
            const scoreText = row.confluenceScore.toFixed(2);
            const scoreColored = row.confluenceScore >= 65
                ? (0, theme_1.green)(scoreText)
                : row.confluenceScore >= 55
                    ? (0, theme_1.yellow)(scoreText)
                    : (0, theme_1.red)(scoreText);
            const biasColored = row.bias === "BULLISH BIAS"
                ? (0, theme_1.green)(row.bias)
                : row.bias === "BEARISH BIAS"
                    ? (0, theme_1.red)(row.bias)
                    : (0, theme_1.muted)(row.bias);
            const directionText = row.directionalIndex.toFixed(2);
            const directionColored = row.directionalIndex > 0
                ? (0, theme_1.green)(directionText)
                : row.directionalIndex < 0
                    ? (0, theme_1.red)(directionText)
                    : (0, theme_1.muted)(directionText);
            return [
                row.symbol,
                scoreColored,
                biasColored,
                directionColored,
                `${row.evidence.volumeRatio.toFixed(2)}x`,
                `${row.evidence.buyRatio.toFixed(1)}%`,
            ];
        }),
    }));
    for (const row of topCandidates) {
        if (row.warnings.length) {
            console.log("  Warnings:", row.warnings.join(", "));
        }
    }
    console.log("\nSaved:", OUTPUT_FILE);
    console.log("Status: OBSERVATION ONLY - NOT A TRADE SIGNAL");
}
try {
    main();
}
catch (error) {
    console.error("\nCONFLUENCE ERROR:", error.message);
    process.exitCode = 1;
}
//# sourceMappingURL=market-confluence.js.map