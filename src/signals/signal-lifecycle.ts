import * as fs from "node:fs";
import * as path from "node:path";
import { bold, changeColored, green, moduleHeader, muted, red, table, yellow } from "../ui/theme";

const STATE_DIR = path.resolve("data/state");
const SIGNAL_STATE_FILE = path.join(STATE_DIR, "signal-lifecycle.json");
const SIGNAL_HISTORY_FILE = path.join(STATE_DIR, "signal-history.jsonl");

interface SignalRecord {
  id: string;
  symbol: string;
  direction: "LONG" | "SHORT";
  createdAt: number;
  estimatedReviewAt?: number;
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
  updates: SignalUpdate[];
  outcome: SignalOutcome | null;
  antiReplayHash: string;
  observedHigh?: number;
  observedLow?: number;
}

interface SignalUpdate {
  timestamp: number;
  type: "STRENGTH_CHANGE" | "PRICE_UPDATE" | "REGIME_CHANGE" | "WARNING" | "CANCELLED";
  previousConfidence: number;
  newConfidence: number;
  details: string;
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

function ensureStateDir() {
  fs.mkdirSync(STATE_DIR, { recursive: true });
}

function finalizeOutcome(record: SignalRecord, exitPrice: number): void {
  if (record.outcome !== null) return;
  const closedAt = Date.now();
  const durationMinutes = Math.round((closedAt - record.createdAt) / 60000);
  let pnlPercent = 0;
  if (record.idealPrice !== null && record.idealPrice > 0) {
    if (record.direction === "LONG") {
      pnlPercent = ((exitPrice - record.idealPrice) / record.idealPrice) * 100;
    } else {
      pnlPercent = ((record.idealPrice - exitPrice) / record.idealPrice) * 100;
    }
  }
  let result: SignalOutcome["result"];
  switch (record.status) {
    case "STOP_LOSS": result = "STOP_LOSS"; break;
    case "FULL_TP": result = "TP3"; break;
    case "EXPIRED": result = "EXPIRED"; break;
    case "INVALIDATED": result = "INVALIDATION"; break;
    case "CANCELLED": result = "CANCELLED"; break;
    case "PARTIAL_TP": result = "PARTIAL"; break;
    default: result = "EXPIRED"; break;
  }
  record.outcome = {
    closedAt,
    result,
    exitPrice: Math.round(exitPrice * 10000) / 10000,
    pnlPercent: Math.round(pnlPercent * 100) / 100,
    maxFavorable: Math.round((
      record.idealPrice && record.idealPrice > 0
        ? (record.direction === "LONG"
            ? ((record.observedHigh ?? exitPrice) - record.idealPrice) / record.idealPrice * 100
            : (record.idealPrice - (record.observedLow ?? exitPrice)) / record.idealPrice * 100)
        : Math.max(0, pnlPercent)
    ) * 100) / 100,
    maxAdverse: Math.round((
      record.idealPrice && record.idealPrice > 0
        ? (record.direction === "LONG"
            ? ((record.observedLow ?? exitPrice) - record.idealPrice) / record.idealPrice * 100
            : (record.idealPrice - (record.observedHigh ?? exitPrice)) / record.idealPrice * 100)
        : Math.min(0, pnlPercent)
    ) * 100) / 100,
    durationMinutes
  };
}

function loadState(): Map<string, SignalRecord> {
  const state = new Map<string, SignalRecord>();
  try {
    if (fs.existsSync(SIGNAL_STATE_FILE)) {
      const raw = fs.readFileSync(SIGNAL_STATE_FILE, "utf8");
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object") {
        for (const [id, record] of Object.entries(parsed)) {
          state.set(id, record as SignalRecord);
        }
      }
    }
  } catch (e) {
    console.warn("Failed to load signal state:", (e as Error).message);
  }
  return state;
}

function saveState(state: Map<string, SignalRecord>) {
  ensureStateDir();
  const temp = SIGNAL_STATE_FILE + ".tmp";
  const data = Object.fromEntries(state);
  fs.writeFileSync(temp, JSON.stringify(data, null, 2), "utf8");
  fs.renameSync(temp, SIGNAL_STATE_FILE);
}

function appendHistory(record: SignalRecord) {
  ensureStateDir();
  fs.appendFileSync(SIGNAL_HISTORY_FILE, JSON.stringify(record) + "\n", "utf8");
}

function generateSignalId(signal: any): string {
  const str = `${signal.symbol}|${signal.direction}|${signal.timestamp}|${signal.entry.idealPrice ?? "none"}`;
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = ((hash << 5) - hash) + str.charCodeAt(i);
    hash |= 0;
  }
  return `${signal.symbol}_${signal.direction}_${Math.abs(hash).toString(36)}`;
}

function computeAntiReplayHash(signal: any): string {
  const keyData = `${signal.symbol}|${signal.direction}|${Math.floor(signal.timestamp / 60000)}|${signal.entry.idealPrice ?? 0}|${signal.scalpingDuration.minutes}`;
  let hash = 0;
  for (let i = 0; i < keyData.length; i++) {
    hash = ((hash << 5) - hash) + keyData.charCodeAt(i);
    hash |= 0;
  }
  return Math.abs(hash).toString(36);
}

function isSignalExpired(record: SignalRecord): boolean {
  return Date.now() >= record.expiresAt;
}

function checkSignalWeakening(record: SignalRecord, currentConfidence: number): SignalUpdate | null {
  const confidenceDrop = record.confidence - currentConfidence;
  if (confidenceDrop >= 15) {
    return {
      timestamp: Date.now(),
      type: "STRENGTH_CHANGE",
      previousConfidence: record.confidence,
      newConfidence: currentConfidence,
      details: `Confidence dropped ${confidenceDrop} points (${record.confidence} → ${currentConfidence})`
    };
  }
  if (record.signalStatus === "STRONG" && currentConfidence < 65) {
    return {
      timestamp: Date.now(),
      type: "STRENGTH_CHANGE",
      previousConfidence: record.confidence,
      newConfidence: currentConfidence,
      details: `Signal degraded from STRONG to ${currentConfidence >= 45 ? "VALID" : currentConfidence >= 25 ? "EARLY" : "WAIT"}`
    };
  }
  if (record.signalStatus === "VALID" && currentConfidence < 45) {
    return {
      timestamp: Date.now(),
      type: "STRENGTH_CHANGE",
      previousConfidence: record.confidence,
      newConfidence: currentConfidence,
      details: `Signal degraded from VALID to EARLY/WAIT`
    };
  }
  return null;
}

function checkInvalidation(record: SignalRecord, currentPrice: number): SignalUpdate | null {
  if (record.direction === "LONG" && record.invalidation !== null && currentPrice <= record.invalidation) {
    return {
      timestamp: Date.now(),
      type: "WARNING",
      previousConfidence: record.confidence,
      newConfidence: 0,
      details: `INVALIDATION TRIGGERED: Price ${currentPrice} <= invalidation ${record.invalidation}`
    };
  }
  if (record.direction === "SHORT" && record.invalidation !== null && currentPrice >= record.invalidation) {
    return {
      timestamp: Date.now(),
      type: "WARNING",
      previousConfidence: record.confidence,
      newConfidence: 0,
      details: `INVALIDATION TRIGGERED: Price ${currentPrice} >= invalidation ${record.invalidation}`
    };
  }
  return null;
}

function checkEntryStatus(record: SignalRecord, currentPrice: number): "NOT_REACHED" | "ENTRY_ZONE" | "PASSED" {
  if (!record.entryZone) return "NOT_REACHED";
  if (record.direction === "LONG") {
    if (currentPrice >= record.entryZone.low && currentPrice <= record.entryZone.high) return "ENTRY_ZONE";
    if (currentPrice > record.entryZone.high) return "PASSED";
  } else {
    if (currentPrice <= record.entryZone.high && currentPrice >= record.entryZone.low) return "ENTRY_ZONE";
    if (currentPrice < record.entryZone.low) return "PASSED";
  }
  return "NOT_REACHED";
}

async function fetchCurrentPrice(symbol: string): Promise<number | null> {
  try {
    const axios = await import("axios");
    const { BINANCE_API, FUTURES_API_VERSION } = await import("../binance-client");
    const response = await axios.default.get(
      `${BINANCE_API}${FUTURES_API_VERSION}/ticker/price`,
      { params: { symbol }, timeout: 5000 }
    );
    const price = Number(response.data?.price);
    return Number.isFinite(price) && price > 0 ? price : null;
  } catch {
    return null;
  }
}

export async function registerSignal(signal: any): Promise<SignalRecord | null> {
  if (!signal || signal.direction === "NONE" || signal.entry.status !== "CONFIRMED") {
    return null;
  }
  
  const state = loadState();
  const signalId = generateSignalId(signal);
  const antiReplayHash = computeAntiReplayHash(signal);
  
  for (const [, existing] of state) {
    if (existing.antiReplayHash === antiReplayHash && (existing.status === "ACTIVE" || existing.status === "PARTIAL_TP")) {
      console.log(`Anti-replay: Signal ${signalId} matches existing active signal ${existing.id}`);
      return null;
    }
  }
  
  const now = Date.now();
  const durationMs = signal.scalpingDuration.minutes * 60 * 1000;
  const expiresAt = now + durationMs * 3;
  
  const record: SignalRecord = {
    id: signalId,
    symbol: signal.symbol,
    direction: signal.direction,
    createdAt: now,
    estimatedReviewAt: now + durationMs,
    expiresAt,
    entryZone: signal.entry.zone,
    idealPrice: signal.entry.idealPrice,
    stopLoss: signal.riskManagement.stopLoss,
    tp1: signal.riskManagement.tp1,
    tp2: signal.riskManagement.tp2,
    tp3: signal.riskManagement.tp3,
    invalidation: signal.riskManagement.invalidation,
    scalpingDuration: signal.scalpingDuration.minutes,
    status: "ACTIVE",
    confidence: signal.signalStatus.confidence,
    signalStatus: signal.signalStatus.status,
    marketRegime: signal.marketDetections.marketRegime,
    lastUpdate: now,
    updates: [],
    outcome: null,
    antiReplayHash
  };
  
  state.set(signalId, record);
  saveState(state);
  
  console.log(`Registered signal: ${signalId} (expires in ${Math.round((expiresAt - now) / 60000)}min)`);
  return record;
}

export async function monitorSignals(): Promise<void> {
  const state = loadState();
  const now = Date.now();
  let changed = false;

  const isHit = (direction: "LONG" | "SHORT", price: number, target: number): boolean =>
    direction === "LONG" ? price >= target : price <= target;

  for (const record of state.values()) {
    if (record.status !== "ACTIVE" && record.status !== "PARTIAL_TP") continue;

    const currentPrice = await fetchCurrentPrice(record.symbol);
    if (currentPrice === null) continue;

    record.observedHigh = Math.max(record.observedHigh ?? currentPrice, currentPrice);
    record.observedLow = Math.min(record.observedLow ?? currentPrice, currentPrice);
    changed = true;

    const updates: SignalUpdate[] = [];
    const addUpdate = (target: string, details: string) => {
      const alreadyRecorded = record.updates.some(u => u.details.startsWith(`${target} hit at `));
      const addedThisCycle = updates.some(u => u.details.startsWith(`${target} hit at `));
      if (!alreadyRecorded && !addedThisCycle) {
        updates.push({
          timestamp: now,
          type: "STRENGTH_CHANGE",
          previousConfidence: record.confidence,
          newConfidence: record.confidence,
          details
        });
      }
    };

    // Satu status terminal saja yang boleh menang dalam satu siklus.
    if (isSignalExpired(record)) {
      record.status = "EXPIRED";
      finalizeOutcome(record, currentPrice);
      updates.push({
        timestamp: now,
        type: "WARNING",
        previousConfidence: record.confidence,
        newConfidence: 0,
        details: `Signal expired at ${currentPrice}`
      });
    } else {
      // SL tetap dipantau walaupun TP1 sudah tercapai.
      const slHit = record.stopLoss !== null &&
        (record.direction === "LONG"
          ? currentPrice <= record.stopLoss
          : currentPrice >= record.stopLoss);

      if (slHit) {
        record.status = "STOP_LOSS";
        finalizeOutcome(record, currentPrice);
        updates.push({
          timestamp: now,
          type: "WARNING",
          previousConfidence: record.confidence,
          newConfidence: 0,
          details: `Stop loss hit at ${currentPrice}`
        });
      } else {
        const invalidation = checkInvalidation(record, currentPrice);
        if (invalidation) {
          record.status = "INVALIDATED";
          finalizeOutcome(record, currentPrice);
          updates.push(invalidation);
        } else {
          const entryStatus = checkEntryStatus(record, currentPrice);
          if (
            entryStatus === "ENTRY_ZONE" &&
            !record.updates.some(u => u.details.startsWith("Price entered entry zone"))
          ) {
            updates.push({
              timestamp: now,
              type: "PRICE_UPDATE",
              previousConfidence: record.confidence,
              newConfidence: record.confidence,
              details: `Price entered entry zone (${record.entryZone?.low}-${record.entryZone?.high})`
            });
          }

          // Target diproses berurutan. Jika harga melompat melewati beberapa target,
          // semua target yang terlewati dicatat satu kali dalam urutan yang benar.
          if (record.tp1 !== null && isHit(record.direction, currentPrice, record.tp1)) {
            addUpdate("TP1", `TP1 hit at ${currentPrice}`);
            record.status = "PARTIAL_TP";
          }

          const tp1Reached = record.tp1 === null ||
            record.updates.some(u => u.details.startsWith("TP1 hit at ")) ||
            updates.some(u => u.details.startsWith("TP1 hit at "));

          if (
            tp1Reached &&
            record.tp2 !== null &&
            isHit(record.direction, currentPrice, record.tp2)
          ) {
            addUpdate("TP2", `TP2 hit at ${currentPrice}`);
          }

          const tp2Reached = record.tp2 === null ||
            record.updates.some(u => u.details.startsWith("TP2 hit at ")) ||
            updates.some(u => u.details.startsWith("TP2 hit at "));

          if (
            tp1Reached &&
            tp2Reached &&
            record.tp3 !== null &&
            isHit(record.direction, currentPrice, record.tp3)
          ) {
            addUpdate("TP3", `TP3 hit at ${currentPrice}`);
            record.status = "FULL_TP";
            finalizeOutcome(record, currentPrice);
          }
        }
      }
    }

    if (updates.length > 0) {
      record.updates.push(...updates);
      record.lastUpdate = now;
      changed = true;
    }
  }

  if (changed) saveState(state);
}

export async function cancelSignal(signalId: string, reason: string = "Manual cancellation"): Promise<boolean> {
  const state = loadState();
  const record = state.get(signalId);

  if (!record || (record.status !== "ACTIVE" && record.status !== "PARTIAL_TP")) {
    console.log(`Signal ${signalId} not found or not active`);
    return false;
  }

  const currentPrice = await fetchCurrentPrice(record.symbol);
  if (currentPrice === null) {
    console.log(`Cancellation postponed: current price unavailable for ${record.symbol}`);
    return false;
  }

  record.observedHigh = Math.max(record.observedHigh ?? currentPrice, currentPrice);
  record.observedLow = Math.min(record.observedLow ?? currentPrice, currentPrice);
  record.status = "CANCELLED";
  finalizeOutcome(record, currentPrice);
  record.updates.push({
    timestamp: Date.now(),
    type: "CANCELLED",
    previousConfidence: record.confidence,
    newConfidence: 0,
    details: reason
  });
  record.lastUpdate = Date.now();

  appendHistory(record);
  state.delete(signalId);
  saveState(state);

  console.log(`Cancelled signal: ${signalId} - ${reason}`);
  return true;
}

export async function getActiveSignals(): Promise<SignalRecord[]> {
  const state = loadState();
  return Array.from(state.values()).filter(r => r.status === "ACTIVE" || r.status === "PARTIAL_TP");
}

export async function getSignalHistory(limit: number = 100): Promise<SignalRecord[]> {
  try {
    if (!fs.existsSync(SIGNAL_HISTORY_FILE)) return [];
    const lines = fs.readFileSync(SIGNAL_HISTORY_FILE, "utf8").trim().split("\n").filter(Boolean);
    const records = lines.map(l => JSON.parse(l) as SignalRecord);
    return records.slice(-limit).reverse();
  } catch {
    return [];
  }
}

export async function cleanupExpiredSignals(): Promise<number> {
  const state = loadState();
  let removed = 0;

  for (const [id, record] of state) {
    if (record.status === "ACTIVE" || record.status === "PARTIAL_TP") {
      if (!isSignalExpired(record)) continue;

      const currentPrice = await fetchCurrentPrice(record.symbol);
      if (currentPrice === null) continue;

      record.observedHigh = Math.max(record.observedHigh ?? currentPrice, currentPrice);
      record.observedLow = Math.min(record.observedLow ?? currentPrice, currentPrice);
      record.status = "EXPIRED";
      finalizeOutcome(record, currentPrice);
    }

      if (record.outcome === null) {
        const price = await fetchCurrentPrice(record.symbol);
        if (price === null) continue;
        finalizeOutcome(record, price);
      }
      appendHistory(record);
      state.delete(id);
      removed++;
  }

  if (removed > 0) saveState(state);
  return removed;
}

function formatUTC(timestamp: number): string {
  return new Intl.DateTimeFormat("id-ID", {
    timeZone: "UTC",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23"
  }).format(new Date(timestamp)) + " UTC";
}

function formatCountdown(milliseconds: number): string {
  if (milliseconds <= 0) return "WAKTUNYA EVALUASI";
  const totalSeconds = Math.ceil(milliseconds / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return hours > 0
    ? `${hours}j ${minutes}m ${seconds}dtk lagi`
    : `${minutes}m ${seconds}dtk lagi`;
}

export async function displaySignalDashboard(): Promise<void> {
  const active = await getActiveSignals();
  const history = await getSignalHistory(20);

  console.log("");
  console.log(moduleHeader("SIGNAL LIFECYCLE DASHBOARD"));
  console.log(`Active / partial signals: ${active.length}`);
  console.log(`Historical signals (last 20): ${history.length}`);

  if (active.length > 0) {
    console.log("");
    console.log(bold("ACTIVE SIGNALS"));
    console.log(table({
      columns: [
        { header: "ID" },
        { header: "SYMBOL" },
        { header: "DIR" },
        { header: "STATUS" },
        { header: "AGE", align: "right" },
        { header: "REMAIN", align: "right" },
        { header: "CONF", align: "right" },
        { header: "SIGNAL" },
        { header: "ENTRY ZONE" },
      ],
      rows: active.map((s) => {
        const now = Date.now();
        const ageMin = Math.round((now - s.createdAt) / 60000);
        const remainingMin = Math.round((s.expiresAt - now) / 60000);
        const dirColored = s.direction === "LONG" ? green(s.direction) : red(s.direction);
        return [
          s.id,
          s.symbol,
          dirColored,
          statusColored(s.status),
          `${ageMin}m`,
          `${remainingMin}m`,
          String(s.confidence),
          s.signalStatus,
          s.entryZone ? `Zone: ${s.entryZone.low}-${s.entryZone.high}` : "No zone",
        ];
      }),
    }));

    for (const s of active) {
      const now = Date.now();
      const reviewAt = s.estimatedReviewAt ?? (s.createdAt + s.scalpingDuration * 60000);
      console.log(`  ${s.id} ENTRY: ${s.idealPrice ?? "N/A"} | SL: ${s.stopLoss ?? "N/A"} | TP1: ${s.tp1 ?? "N/A"} | TP2: ${s.tp2 ?? "N/A"} | TP3: ${s.tp3 ?? "N/A"}`);
      console.log(`  EST. EVALUASI: ${formatUTC(reviewAt)} | ${formatCountdown(reviewAt - now)}`);
      if (s.updates.length > 0) {
        const last = s.updates[s.updates.length - 1];
        console.log(`  Last update: ${new Date(last.timestamp).toLocaleTimeString("en-GB", { timeZone: "UTC", hour12: false })} - ${last.details}`);
      }
    }
  }

  if (history.length > 0) {
    console.log("");
    console.log(bold("RECENT HISTORY"));
    console.log(table({
      columns: [
        { header: "SYMBOL" },
        { header: "DIR" },
        { header: "OUTCOME" },
        { header: "DUR", align: "right" },
        { header: "CONF", align: "right" },
        { header: "EXIT", align: "right" },
        { header: "CLOSED" },
      ],
      rows: history.slice(0, 10).map((h) => {
        const outcomeText = h.outcome
          ? `${h.outcome.result} (${h.outcome.pnlPercent >= 0 ? "+" : ""}${h.outcome.pnlPercent.toFixed(2)}%)`
          : h.status;
        const outcomeColored = h.outcome
          ? changeColored(outcomeText, h.outcome.pnlPercent)
          : statusColored(h.status);
        const dirColored = h.direction === "LONG" ? green(h.direction) : red(h.direction);
        return [
          h.symbol,
          dirColored,
          outcomeColored,
          h.outcome ? `${h.outcome.durationMinutes}m` : "N/A",
          String(h.confidence),
          h.outcome ? String(h.outcome.exitPrice) : "N/A",
          h.outcome?.closedAt ? formatUTC(h.outcome.closedAt) : "N/A",
        ];
      }),
    }));
  }
}

function statusColored(status: SignalRecord["status"]): string {
  switch (status) {
    case "ACTIVE":
    case "FULL_TP":
      return green(status);
    case "PARTIAL_TP":
      return yellow(status);
    case "STOP_LOSS":
    case "INVALIDATED":
      return red(status);
    default:
      return muted(status);
  }
}

async function main() {
  const args = process.argv.slice(2);
  const command = args[0];
  
  switch (command) {
    case "monitor":
      await monitorSignals();
      console.log("Monitoring complete");
      break;
    case "dashboard":
      await displaySignalDashboard();
      break;
    case "cleanup":
      const removed = await cleanupExpiredSignals();
      console.log(`Cleaned up ${removed} expired/cancelled signals`);
      break;
    case "register":
      console.log("Usage: registerSignal() from signal-intelligence output");
      break;
    default:
      console.log("Commands: monitor, dashboard, cleanup");
  }
}

if (require.main === module) {
  main().catch(console.error);
}
