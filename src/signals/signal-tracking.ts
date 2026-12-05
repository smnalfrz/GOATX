import * as fs from "node:fs";
import * as path from "node:path";
import { bold, changeColored, green, moduleHeader, red, table, yellow } from "../ui/theme";

const STATE_DIR = path.resolve("data/state");
const SIGNAL_HISTORY_FILE = path.join(STATE_DIR, "signal-history.jsonl");

interface SignalRecord {
  id: string;
  symbol: string;
  direction: "LONG" | "SHORT";
  createdAt: number;
  expiresAt: number;
  entryZone: { low: number; high: number } | null;
  idealPrice: number | null;
  stopLoss: number | null;
  tp1: number | null;
  tp2: number | null;
  tp3: number | null;
  invalidation: number | null;
  scalpingDuration: number;
  status: "ACTIVE" | "EXPIRED" | "CANCELLED" | "INVALIDATED" | "PARTIAL_TP" | "FULL_TP" | "STOP_LOSS";
  confidence: number;
  signalStatus: "STRONG" | "VALID" | "EARLY" | "WAIT" | "INVALID";
  marketRegime: string;
  lastUpdate: number;
  updates: any[];
  outcome: SignalOutcome | null;
  antiReplayHash: string;
}

interface SignalOutcome {
  closedAt: number;
  result: "TP1" | "TP2" | "TP3" | "STOP_LOSS" | "INVALIDATION" | "EXPIRED" | "CANCELLED" | "PARTIAL";
  exitPrice: number;
  pnlPercent: number;
  maxFavorable: number;
  maxAdverse: number;
  durationMinutes: number;
}

interface AccuracyStats {
  total: number;
  completed: number;
  winRate: number;
  avgPnl: number;
  avgDuration: number;
  byDuration: Record<number, { total: number; wins: number; winRate: number; avgPnl: number }>;
  byPair: Record<string, { total: number; wins: number; winRate: number; avgPnl: number }>;
  byDirection: Record<"LONG" | "SHORT", { total: number; wins: number; winRate: number; avgPnl: number }>;
  bySignalStatus: Record<string, { total: number; wins: number; winRate: number; avgPnl: number }>;
  byMarketRegime: Record<string, { total: number; wins: number; winRate: number; avgPnl: number }>;
  outcomes: Record<string, number>;
}

function loadHistory(): SignalRecord[] {
  try {
    if (!fs.existsSync(SIGNAL_HISTORY_FILE)) return [];
    const lines = fs.readFileSync(SIGNAL_HISTORY_FILE, "utf8").trim().split("\n").filter(Boolean);
    return lines.map(l => JSON.parse(l) as SignalRecord);
  } catch {
    return [];
  }
}

function computeAccuracyStats(records: SignalRecord[]): AccuracyStats {
  const completed = records.filter(r => r.outcome !== null);
  const active = records.filter(r => r.status === "ACTIVE" || r.status === "PARTIAL_TP");
  
  const stats: AccuracyStats = {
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
  
  if (completed.length === 0) return stats;
  
  let totalPnl = 0;
  let totalDuration = 0;
  let wins = 0;
  
  for (const record of completed) {
    const o = record.outcome!;
    const isWin = o.pnlPercent > 0;
    const durationKey = record.scalpingDuration;
    const pairKey = record.symbol;
    const dirKey = record.direction;
    const statusKey = record.signalStatus;
    const regimeKey = record.marketRegime || "UNKNOWN";
    const outcomeKey = o.result;
    
    totalPnl += o.pnlPercent;
    totalDuration += o.durationMinutes;
    if (isWin) wins++;
    
    if (!stats.byDuration[durationKey]) stats.byDuration[durationKey] = { total: 0, wins: 0, winRate: 0, avgPnl: 0 };
    stats.byDuration[durationKey].total++;
    if (isWin) stats.byDuration[durationKey].wins++;
    stats.byDuration[durationKey].avgPnl += o.pnlPercent;
    
    if (!stats.byPair[pairKey]) stats.byPair[pairKey] = { total: 0, wins: 0, winRate: 0, avgPnl: 0 };
    stats.byPair[pairKey].total++;
    if (isWin) stats.byPair[pairKey].wins++;
    stats.byPair[pairKey].avgPnl += o.pnlPercent;
    
    stats.byDirection[dirKey].total++;
    if (isWin) stats.byDirection[dirKey].wins++;
    stats.byDirection[dirKey].avgPnl += o.pnlPercent;
    
    if (!stats.bySignalStatus[statusKey]) stats.bySignalStatus[statusKey] = { total: 0, wins: 0, winRate: 0, avgPnl: 0 };
    stats.bySignalStatus[statusKey].total++;
    if (isWin) stats.bySignalStatus[statusKey].wins++;
    stats.bySignalStatus[statusKey].avgPnl += o.pnlPercent;
    
    if (!stats.byMarketRegime[regimeKey]) stats.byMarketRegime[regimeKey] = { total: 0, wins: 0, winRate: 0, avgPnl: 0 };
    stats.byMarketRegime[regimeKey].total++;
    if (isWin) stats.byMarketRegime[regimeKey].wins++;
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
    const d = stats.byDirection[key as "LONG" | "SHORT"];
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

function formatPercent(value: number): string {
  const sign = value >= 0 ? "+" : "";
  return `${sign}${value.toFixed(2)}%`;
}

function formatNumber(value: number): string {
  return value.toFixed(2);
}

export function displayTrackingDashboard(): void {
  const records = loadHistory();
  const stats = computeAccuracyStats(records);

  console.log("");
  console.log(moduleHeader("GOATX SIGNAL TRACKING DASHBOARD"));
  console.log(`Total signals recorded: ${stats.total}`);
  console.log(`Completed signals: ${stats.completed}`);
  console.log(`Active (excluded from stats): ${stats.total - stats.completed}`);

  if (stats.completed === 0) {
    console.log("\nNo completed signals yet. Statistics require closed signals.");
    return;
  }

  console.log("");
  console.log(bold("OVERALL PERFORMANCE"));
  console.log(`Win Rate: ${changeColored(formatPercent(stats.winRate), stats.winRate)} (${stats.completed} trades)`);
  console.log(`Avg PnL: ${changeColored(formatPercent(stats.avgPnl), stats.avgPnl)}`);
  console.log(`Avg Duration: ${stats.avgDuration.toFixed(1)} min`);

  console.log("");
  console.log(bold("OUTCOME DISTRIBUTION"));
  for (const [outcome, count] of Object.entries(stats.outcomes).sort((a, b) => b[1] - a[1])) {
    const pct = (count / stats.completed * 100).toFixed(1);
    console.log(`  ${outcome}: ${count} (${pct}%)`);
  }

  console.log("");
  console.log(bold("BY SCALPING DURATION"));
  console.log(table({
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
        changeColored(formatPercent(d.avgPnl), d.avgPnl),
      ]),
  }));

  console.log("");
  console.log(bold("BY DIRECTION"));
  console.log(table({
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
      changeColored(formatPercent(d.avgPnl), d.avgPnl),
    ]),
  }));

  console.log("");
  console.log(bold("BY SIGNAL STATUS"));
  console.log(table({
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
        changeColored(formatPercent(d.avgPnl), d.avgPnl),
      ]),
  }));

  console.log("");
  console.log(bold("BY MARKET REGIME"));
  console.log(table({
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
        changeColored(formatPercent(d.avgPnl), d.avgPnl),
      ]),
  }));

  console.log("");
  console.log(bold("TOP PAIRS (min 3 trades)"));
  const topPairs = Object.entries(stats.byPair)
    .filter(([, d]) => d.total >= 3)
    .sort((a, b) => b[1].total - a[1].total)
    .slice(0, 15);
  console.log(table({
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
      changeColored(formatPercent(d.avgPnl), d.avgPnl),
    ]),
  }));

  console.log("");
  console.log(bold("RECENT TRADES (last 10)"));
  const recent = records
    .filter(r => r.outcome !== null)
    .sort((a, b) => (b.outcome!.closedAt) - (a.outcome!.closedAt))
    .slice(0, 10);
  console.log(table({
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
      const o = r.outcome!;
      const dirColored = r.direction === "LONG" ? green(r.direction) : red(r.direction);
      return [
        r.symbol,
        dirColored,
        o.result,
        changeColored(formatPercent(o.pnlPercent), o.pnlPercent),
        `${o.durationMinutes}m`,
        String(r.confidence),
        r.signalStatus,
      ];
    }),
  }));
}

function winRateColored(formatted: string, value: number): string {
  if (value >= 50) return green(formatted);
  if (value >= 25) return yellow(formatted);
  return red(formatted);
}

export function exportStatsCSV(): string {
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
