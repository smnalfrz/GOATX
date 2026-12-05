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
exports.displayTrackingDashboard = displayTrackingDashboard;
exports.exportStatsCSV = exportStatsCSV;
const fs = __importStar(require("node:fs"));
const path = __importStar(require("node:path"));
const theme_1 = require("../ui/theme");
const STATE_DIR = path.resolve("data/state");
const SIGNAL_HISTORY_FILE = path.join(STATE_DIR, "signal-history.jsonl");
function loadHistory() {
    try {
        if (!fs.existsSync(SIGNAL_HISTORY_FILE))
            return [];
        const lines = fs.readFileSync(SIGNAL_HISTORY_FILE, "utf8").trim().split("\n").filter(Boolean);
        return lines.map(l => JSON.parse(l));
    }
    catch {
        return [];
    }
}
function computeAccuracyStats(records) {
    const completed = records.filter(r => r.outcome !== null);
    const active = records.filter(r => r.status === "ACTIVE" || r.status === "PARTIAL_TP");
    const stats = {
        total: records.length,
        completed: completed.length,
        winRate: 0,
        avgPnl: 0,
        avgDuration: 0,
        byDuration: {},
        byPair: {},
        byDirection: { LONG: { total: 0, wins: 0, winRate: 0, avgPnl: 0 }, SHORT: { total: 0, wins: 0, winRate: 0, avgPnl: 0 } },
        bySignalStatus: {},
        byMarketRegime: {},
        outcomes: {}
    };
    if (completed.length === 0)
        return stats;
    let totalPnl = 0;
    let totalDuration = 0;
    let wins = 0;
    for (const record of completed) {
        const o = record.outcome;
        const isWin = o.pnlPercent > 0;
        const durationKey = record.scalpingDuration;
        const pairKey = record.symbol;
        const dirKey = record.direction;
        const statusKey = record.signalStatus;
        const regimeKey = record.marketRegime || "UNKNOWN";
        const outcomeKey = o.result;
        totalPnl += o.pnlPercent;
        totalDuration += o.durationMinutes;
        if (isWin)
            wins++;
        if (!stats.byDuration[durationKey])
            stats.byDuration[durationKey] = { total: 0, wins: 0, winRate: 0, avgPnl: 0 };
        stats.byDuration[durationKey].total++;
        if (isWin)
            stats.byDuration[durationKey].wins++;
        stats.byDuration[durationKey].avgPnl += o.pnlPercent;
        if (!stats.byPair[pairKey])
            stats.byPair[pairKey] = { total: 0, wins: 0, winRate: 0, avgPnl: 0 };
        stats.byPair[pairKey].total++;
        if (isWin)
            stats.byPair[pairKey].wins++;
        stats.byPair[pairKey].avgPnl += o.pnlPercent;
        stats.byDirection[dirKey].total++;
        if (isWin)
            stats.byDirection[dirKey].wins++;
        stats.byDirection[dirKey].avgPnl += o.pnlPercent;
        if (!stats.bySignalStatus[statusKey])
            stats.bySignalStatus[statusKey] = { total: 0, wins: 0, winRate: 0, avgPnl: 0 };
        stats.bySignalStatus[statusKey].total++;
        if (isWin)
            stats.bySignalStatus[statusKey].wins++;
        stats.bySignalStatus[statusKey].avgPnl += o.pnlPercent;
        if (!stats.byMarketRegime[regimeKey])
            stats.byMarketRegime[regimeKey] = { total: 0, wins: 0, winRate: 0, avgPnl: 0 };
        stats.byMarketRegime[regimeKey].total++;
        if (isWin)
            stats.byMarketRegime[regimeKey].wins++;
        stats.byMarketRegime[regimeKey].avgPnl += o.pnlPercent;
        stats.outcomes[outcomeKey] = (stats.outcomes[outcomeKey] || 0) + 1;
    }
    stats.winRate = wins / completed.length * 100;
    stats.avgPnl = totalPnl / completed.length;
    stats.avgDuration = totalDuration / completed.length;
    for (const key of Object.keys(stats.byDuration)) {
        const d = stats.byDuration[Number(key)];
        d.winRate = d.total > 0 ? d.wins / d.total * 100 : 0;
        d.avgPnl = d.total > 0 ? d.avgPnl / d.total : 0;
    }
    for (const key of Object.keys(stats.byPair)) {
        const d = stats.byPair[key];
        d.winRate = d.total > 0 ? d.wins / d.total * 100 : 0;
        d.avgPnl = d.total > 0 ? d.avgPnl / d.total : 0;
    }
    for (const key of Object.keys(stats.byDirection)) {
        const d = stats.byDirection[key];
        d.winRate = d.total > 0 ? d.wins / d.total * 100 : 0;
        d.avgPnl = d.total > 0 ? d.avgPnl / d.total : 0;
    }
    for (const key of Object.keys(stats.bySignalStatus)) {
        const d = stats.bySignalStatus[key];
        d.winRate = d.total > 0 ? d.wins / d.total * 100 : 0;
        d.avgPnl = d.total > 0 ? d.avgPnl / d.total : 0;
    }
    for (const key of Object.keys(stats.byMarketRegime)) {
        const d = stats.byMarketRegime[key];
        d.winRate = d.total > 0 ? d.wins / d.total * 100 : 0;
        d.avgPnl = d.total > 0 ? d.avgPnl / d.total : 0;
    }
    return stats;
}
function formatPercent(value) {
    const sign = value >= 0 ? "+" : "";
    return `${sign}${value.toFixed(2)}%`;
}
function formatNumber(value) {
    return value.toFixed(2);
}
function displayTrackingDashboard() {
    const records = loadHistory();
    const stats = computeAccuracyStats(records);
    console.log("");
    console.log((0, theme_1.moduleHeader)("GOATX SIGNAL TRACKING DASHBOARD"));
    console.log(`Total signals recorded: ${stats.total}`);
    console.log(`Completed signals: ${stats.completed}`);
    console.log(`Active (excluded from stats): ${stats.total - stats.completed}`);
    if (stats.completed === 0) {
        console.log("\nNo completed signals yet. Statistics require closed signals.");
        return;
    }
    console.log("");
    console.log((0, theme_1.bold)("OVERALL PERFORMANCE"));
    console.log(`Win Rate: ${(0, theme_1.changeColored)(formatPercent(stats.winRate), stats.winRate)} (${stats.completed} trades)`);
    console.log(`Avg PnL: ${(0, theme_1.changeColored)(formatPercent(stats.avgPnl), stats.avgPnl)}`);
    console.log(`Avg Duration: ${stats.avgDuration.toFixed(1)} min`);
    console.log("");
    console.log((0, theme_1.bold)("OUTCOME DISTRIBUTION"));
    for (const [outcome, count] of Object.entries(stats.outcomes).sort((a, b) => b[1] - a[1])) {
        const pct = (count / stats.completed * 100).toFixed(1);
        console.log(`  ${outcome}: ${count} (${pct}%)`);
    }
    console.log("");
    console.log((0, theme_1.bold)("BY SCALPING DURATION"));
    console.log((0, theme_1.table)({
        columns: [
            { header: "DURATION", align: "right" },
            { header: "TRADES", align: "right" },
            { header: "WINS", align: "right" },
            { header: "WIN%", align: "right" },
            { header: "AVG PNL", align: "right" },
        ],
        rows: Object.entries(stats.byDuration)
            .sort((a, b) => Number(a[0]) - Number(b[0]))
            .map(([dur, d]) => [
            `${dur}m`,
            String(d.total),
            String(d.wins),
            winRateColored(formatPercent(d.winRate), d.winRate),
            (0, theme_1.changeColored)(formatPercent(d.avgPnl), d.avgPnl),
        ]),
    }));
    console.log("");
    console.log((0, theme_1.bold)("BY DIRECTION"));
    console.log((0, theme_1.table)({
        columns: [
            { header: "DIRECTION" },
            { header: "TRADES", align: "right" },
            { header: "WINS", align: "right" },
            { header: "WIN%", align: "right" },
            { header: "AVG PNL", align: "right" },
        ],
        rows: Object.entries(stats.byDirection).map(([dir, d]) => [
            dir,
            String(d.total),
            String(d.wins),
            winRateColored(formatPercent(d.winRate), d.winRate),
            (0, theme_1.changeColored)(formatPercent(d.avgPnl), d.avgPnl),
        ]),
    }));
    console.log("");
    console.log((0, theme_1.bold)("BY SIGNAL STATUS"));
    console.log((0, theme_1.table)({
        columns: [
            { header: "STATUS" },
            { header: "TRADES", align: "right" },
            { header: "WINS", align: "right" },
            { header: "WIN%", align: "right" },
            { header: "AVG PNL", align: "right" },
        ],
        rows: Object.entries(stats.bySignalStatus)
            .sort((a, b) => b[1].total - a[1].total)
            .map(([status, d]) => [
            status,
            String(d.total),
            String(d.wins),
            winRateColored(formatPercent(d.winRate), d.winRate),
            (0, theme_1.changeColored)(formatPercent(d.avgPnl), d.avgPnl),
        ]),
    }));
    console.log("");
    console.log((0, theme_1.bold)("BY MARKET REGIME"));
    console.log((0, theme_1.table)({
        columns: [
            { header: "REGIME" },
            { header: "TRADES", align: "right" },
            { header: "WINS", align: "right" },
            { header: "WIN%", align: "right" },
            { header: "AVG PNL", align: "right" },
        ],
        rows: Object.entries(stats.byMarketRegime)
            .sort((a, b) => b[1].total - a[1].total)
            .map(([regime, d]) => [
            regime,
            String(d.total),
            String(d.wins),
            winRateColored(formatPercent(d.winRate), d.winRate),
            (0, theme_1.changeColored)(formatPercent(d.avgPnl), d.avgPnl),
        ]),
    }));
    console.log("");
    console.log((0, theme_1.bold)("TOP PAIRS (min 3 trades)"));
    const topPairs = Object.entries(stats.byPair)
        .filter(([, d]) => d.total >= 3)
        .sort((a, b) => b[1].total - a[1].total)
        .slice(0, 15);
    console.log((0, theme_1.table)({
        columns: [
            { header: "PAIR" },
            { header: "TRADES", align: "right" },
            { header: "WINS", align: "right" },
            { header: "WIN%", align: "right" },
            { header: "AVG PNL", align: "right" },
        ],
        rows: topPairs.map(([pair, d]) => [
            pair,
            String(d.total),
            String(d.wins),
            winRateColored(formatPercent(d.winRate), d.winRate),
            (0, theme_1.changeColored)(formatPercent(d.avgPnl), d.avgPnl),
        ]),
    }));
    console.log("");
    console.log((0, theme_1.bold)("RECENT TRADES (last 10)"));
    const recent = records
        .filter(r => r.outcome !== null)
        .sort((a, b) => (b.outcome.closedAt) - (a.outcome.closedAt))
        .slice(0, 10);
    console.log((0, theme_1.table)({
        columns: [
            { header: "PAIR" },
            { header: "DIR" },
            { header: "RESULT" },
            { header: "PNL", align: "right" },
            { header: "DUR", align: "right" },
            { header: "CONF", align: "right" },
            { header: "STATUS" },
        ],
        rows: recent.map((r) => {
            const o = r.outcome;
            const dirColored = r.direction === "LONG" ? (0, theme_1.green)(r.direction) : (0, theme_1.red)(r.direction);
            return [
                r.symbol,
                dirColored,
                o.result,
                (0, theme_1.changeColored)(formatPercent(o.pnlPercent), o.pnlPercent),
                `${o.durationMinutes}m`,
                String(r.confidence),
                r.signalStatus,
            ];
        }),
    }));
}
function winRateColored(formatted, value) {
    if (value >= 50)
        return (0, theme_1.green)(formatted);
    if (value >= 25)
        return (0, theme_1.yellow)(formatted);
    return (0, theme_1.red)(formatted);
}
function exportStatsCSV() {
    const records = loadHistory();
    const stats = computeAccuracyStats(records);
    let csv = "Metric,Value\n";
    csv += `Total Signals,${stats.total}\n`;
    csv += `Completed,${stats.completed}\n`;
    csv += `Win Rate,${stats.winRate.toFixed(2)}%\n`;
    csv += `Avg PnL,${stats.avgPnl.toFixed(2)}%\n`;
    csv += `Avg Duration,${stats.avgDuration.toFixed(1)} min\n\n`;
    csv += "Duration,Trades,Wins,Win Rate,Avg PnL\n";
    for (const [dur, d] of Object.entries(stats.byDuration).sort((a, b) => Number(a[0]) - Number(b[0]))) {
        csv += `${dur},${d.total},${d.wins},${d.winRate.toFixed(2)}%,${d.avgPnl.toFixed(2)}%\n`;
    }
    csv += "\nDirection,Trades,Wins,Win Rate,Avg PnL\n";
    for (const [dir, d] of Object.entries(stats.byDirection)) {
        csv += `${dir},${d.total},${d.wins},${d.winRate.toFixed(2)}%,${d.avgPnl.toFixed(2)}%\n`;
    }
    csv += "\nSignal Status,Trades,Wins,Win Rate,Avg PnL\n";
    for (const [status, d] of Object.entries(stats.bySignalStatus).sort((a, b) => b[1].total - a[1].total)) {
        csv += `${status},${d.total},${d.wins},${d.winRate.toFixed(2)}%,${d.avgPnl.toFixed(2)}%\n`;
    }
    csv += "\nMarket Regime,Trades,Wins,Win Rate,Avg PnL\n";
    for (const [regime, d] of Object.entries(stats.byMarketRegime).sort((a, b) => b[1].total - a[1].total)) {
        csv += `${regime},${d.total},${d.wins},${d.winRate.toFixed(2)}%,${d.avgPnl.toFixed(2)}%\n`;
    }
    return csv;
}
async function main() {
    const args = process.argv.slice(2);
    const command = args[0];
    switch (command) {
        case "dashboard":
            displayTrackingDashboard();
            break;
        case "export":
            const csv = exportStatsCSV();
            const outFile = path.join(STATE_DIR, `signal-stats-${Date.now()}.csv`);
            fs.writeFileSync(outFile, csv);
            console.log(`Exported to ${outFile}`);
            break;
        default:
            displayTrackingDashboard();
    }
}
if (require.main === module) {
    main().catch(console.error);
}
//# sourceMappingURL=signal-tracking.js.map