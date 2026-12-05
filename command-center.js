const readline = require("readline");
const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");

// Version shown in the header; read at runtime so it always matches
// package.json (fallback keeps the UI working if the file is missing).
let GOATX_VERSION = "2.0.0";
try {
  GOATX_VERSION = require("./package.json").version || GOATX_VERSION;
} catch { /* keep fallback */ }

// ─── Theme ───────────────────────────────────────────────────────────
const C = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  italic: "\x1b[3m",
  underline: "\x1b[4m",
  inverse: "\x1b[7m",
  // Primary palette
  bg: "\x1b[48;5;233m",
  fg: "\x1b[38;5;255m",
  muted: "\x1b[38;5;244m",
  subtle: "\x1b[38;5;239m",
  accent: "\x1b[38;5;51m",
  cyan: "\x1b[38;5;51m",
  accentBg: "\x1b[48;5;23m",
  // Semantic colors
  green: "\x1b[38;5;42m",
  greenBg: "\x1b[48;5;22m",
  red: "\x1b[38;5;196m",
  redBg: "\x1b[48;5;52m",
  yellow: "\x1b[38;5;220m",
  yellowBg: "\x1b[48;5;100m",
  orange: "\x1b[38;5;208m",
  purple: "\x1b[38;5;141m",
  // Grays
  g1: "\x1b[38;5;236m",
  g2: "\x1b[38;5;240m",
  g3: "\x1b[38;5;244m",
  g4: "\x1b[38;5;248m",
  // Utility
  black: "\x1b[38;5;0m",
  white: "\x1b[38;5;231m",
};
const R = C.reset;
const B = C.bold;
const D = C.dim;

// ─── Utilities ───────────────────────────────────────────────────────
const w = process.stdout.columns || 80;
const h = process.stdout.rows || 24;
const cw = Math.min(w, 100); // card width cap

function pad(s, n) {
  const len = s.length;
  if (len >= n) return s;
  return s + " ".repeat(n - len);
}
function padL(s, n) {
  const len = s.length;
  if (len >= n) return s;
  return " ".repeat(n - len) + s;
}
function center(s, n) {
  const len = s.length;
  if (len >= n) return s;
  const left = Math.floor((n - len) / 2);
  return " ".repeat(left) + s + " ".repeat(n - len - left);
}
function truncate(s, n) {
  if (s.length <= n) return s;
  return s.slice(0, n - 1) + "…";
}
function color(str, c) { return c + str + R; }
function green(s) { return color(s, C.green); }
function red(s) { return color(s, C.red); }
function yellow(s) { return color(s, C.yellow); }
function muted(s) { return color(s, C.muted); }
function accent(s) { return color(s, C.accent); }
function bold(s) { return B + s + R; }
function dim(s) { return D + s + R; }

// ─── Box Drawing ─────────────────────────────────────────────────────
function box(lines, opts = {}) {
  const {
    width = cw - 4,
    title = "",
    titleColor = C.accent,
    border = C.g2,
    padding = 1,
  } = opts;
  const inner = width - 2;
  const top = `${C.g2}╭${C.g2}${"─".repeat(inner)}${C.g2}╮${R}`;
  const bottom = `${C.g2}╰${C.g2}${"─".repeat(inner)}${C.g2}╯${R}`;
  const titleLine = title
    ? `${C.g2}│${R} ${color(title, titleColor)} ${" ".repeat(Math.max(0, inner - title.length - 2))} ${C.g2}│${R}`
    : null;
  const content = lines.map(l => {
    const trimmed = truncate(l, inner);
    return `${C.g2}│${R} ${trimmed.padEnd(inner)} ${C.g2}│${R}`;
  });
  return [top, titleLine, ...content, bottom].filter(Boolean).join("\n");
}

// ─── Data Loading ────────────────────────────────────────────────────
const ROOT = __dirname;
const DATA = path.join(ROOT, "data", "snapshots");
const STATE = path.join(ROOT, "data", "state");

function lastLine(file) {
  try {
    const full = path.join(DATA, file);
    if (!fs.existsSync(full)) return null;
    const lines = fs.readFileSync(full, "utf8").trim().split(/\r?\n/).filter(Boolean);
    return lines.length ? JSON.parse(lines[lines.length - 1]) : null;
  } catch { return null; }
}
function stateJson(file) {
  try {
    const full = path.join(STATE, file);
    if (!fs.existsSync(full)) return null;
    return JSON.parse(fs.readFileSync(full, "utf8"));
  } catch { return null; }
}
function timeAgo(ts) {
  if (!ts) return "N/A";
  const d = Date.now() - ts;
  if (d < 60000) return `${Math.floor(d / 1000)}s ago`;
  if (d < 3600000) return `${Math.floor(d / 60000)}m ago`;
  if (d < 86400000) return `${Math.floor(d / 3600000)}h ago`;
  return `${Math.floor(d / 86400000)}d ago`;
}
function num(v, d = 2) {
  if (typeof v !== "number" || !isFinite(v)) return "N/A";
  return v.toFixed(d);
}

// ─── Snapshot Health ─────────────────────────────────────────────────
function checkSnapshots() {
  const files = [
    ["RADAR", "volume-radar.jsonl"],
    ["CANDIDATES", "candidate-coordination.jsonl"],
    ["TRADE FLOW", "trade-flow.jsonl"],
    ["CVD", "cvd-absorption.jsonl"],
    ["ORDER BOOK", "orderbook-intelligence.jsonl"],
    ["PERSISTENCE", "orderbook-persistence.jsonl"],
    ["CONFLUENCE", "market-confluence.jsonl"],
    ["SIGNALS", "signal-events.jsonl"],
    ["SIG-INTL", "signal-intelligence.jsonl"],
  ];
  const results = [];
  for (const [label, file] of files) {
    const snap = lastLine(file);
    const age = snap?.generatedAt || snap?.serverTime || snap?.savedAt;
    let cnt = "-";
    if (snap) {
      if (typeof snap.analyzed === "number") cnt = String(snap.analyzed);
      else if (Array.isArray(snap.candidates)) cnt = String(snap.candidates.length);
      else if (Array.isArray(snap.results)) cnt = String(snap.results.length);
      else if (Array.isArray(snap.signals)) cnt = String(snap.signals.length);
    }
    const status = snap ? (age && Date.now() - age < 300000 ? "ok" : "stale") : "empty";
    results.push({ label, file, snap, age, count: cnt, status });
  }
  // State files
  const lifecycle = stateJson("signal-lifecycle.json");
  const history = stateJson("signal-history.jsonl");
  const activeCount = lifecycle ? Object.values(lifecycle).filter(s => s.status === "ACTIVE" || s.status === "PARTIAL_TP").length : 0;
  const historyCount = history ? Object.keys(history).length : 0;
  return { results, activeCount, historyCount };
}

// ─── Menus ────────────────────────────────────────────────────────────
const modules = {
  "1": [["src/scanner/discovery.ts", "MARKET DISCOVERY"], ["src/scanner/volume-intelligence.ts", "VOLUME RADAR"]],
  "2": [["src/scanner/candidate-coordinator.ts", "CANDIDATE INTELLIGENCE"]],
  "3": [["src/orderflow/trade-flow.ts", "TRADE FLOW"], ["src/orderflow/cvd-absorption.ts", "CVD ABSORPTION"]],
  "4": [["src/orderflow/orderbook-intelligence.ts", "ORDER BOOK INTELLIGENCE"], ["src/orderflow/orderbook-persistence.ts", "ORDER BOOK PERSISTENCE"]],
  "5": [["src/signals/market-confluence.ts", "MARKET CONFLUENCE"]],
  "6": [["src/signals/signal-engine.ts", "SIGNAL ENGINE"]],
  "7": [["src/backtest/historical-collector.ts", "HISTORICAL OBSERVER"]],
  "8": [["src/signals/signal-intelligence.ts", "SIGNAL INTELLIGENCE"]],
  "9": [["src/signals/signal-lifecycle.ts", "SIGNAL LIFECYCLE", ["monitor"]]],
  "10": [["src/signals/signal-tracking.ts", "SIGNAL TRACKING"]],
};

const menu = [
  ["1", "MARKET RADAR", "Discovery + Volume"],
  ["2", "CANDIDATE INTELLIGENCE", "Candidate coordination"],
  ["3", "ORDER FLOW & CVD", "Trade flow + absorption"],
  ["4", "ORDER BOOK MONITOR", "Liquidity + persistence"],
  ["5", "MARKET CONFLUENCE", "Multi-source confirmation"],
  ["6", "SIGNAL ENGINE", "BUY / SELL / WAIT"],
  ["7", "HISTORICAL OBSERVER", "Historical collection"],
  ["8", "SIGNAL INTELLIGENCE", "Smart entry + risk + duration"],
  ["9", "SIGNAL LIFECYCLE", "Monitor + weaken + cancel"],
  ["10", "SIGNAL TRACKING", "Stats + accuracy"],
];

// ─── Signal Card Renderer ────────────────────────────────────────────
function signalCard(sig, idx) {
  const dir = sig.direction || "NONE";
  const dirColor = dir === "LONG" ? C.green : dir === "SHORT" ? C.red : C.muted;
  const dirIcon = dir === "LONG" ? "▲" : dir === "SHORT" ? "▼" : "◆";
  const st = sig.signalStatus || {};
  const status = st.status || "WAIT";
  const conf = st.confidence ?? 0;
  const stColor = status === "STRONG" ? C.green : status === "VALID" ? C.cyan : status === "EARLY" ? C.yellow : status === "INVALID" ? C.red : C.muted;
  const entry = sig.entry || {};
  const eStatus = entry.status || "WAIT";
  const eColor = eStatus === "CONFIRMED" ? C.green : C.yellow;
  const rm = sig.riskManagement || {};
  const sd = sig.scalpingDuration || {};
  const regime = sig.marketDetections?.marketRegime || "N/A";
  const whale = sig.marketDetections?.whaleActivity;
  const sweep = sig.marketDetections?.liquiditySweep;
  const absorption = sig.marketDetections?.cvdAbsorption;
  const momentum = sig.marketDetections?.momentum;

  const inner = cw - 6;
  const lines = [];
  // Header
  lines.push(
    `${color(`${dirIcon} ${dir}`, dirColor)} ${B}${bold(truncate(sig.symbol || "UNKNOWN", 18))}${R}` +
    `  ${color("[" + status + "]", stColor)}` +
    `  ${dim(conf + "%")}`
  );
  // Entry
  if (entry.zone) {
    lines.push(`${dim("  Entry ")}${C.fg} ${pad(num(entry.zone.low, 4), 12)} – ${pad(num(entry.zone.high, 4), 12)}${R} ${color(eStatus, eColor)}`);
  } else {
    lines.push(`${dim("  Entry ")}${C.fg} WAIT${R} ${dim("(no confirmed zone)")}`);
  }
  if (entry.idealPrice) {
    lines.push(`${dim("  Ideal ")}${C.fg} ${num(entry.idealPrice, 4)}${R}`);
  }
  // Scalping + regime
  lines.push(
    `${dim("  Duration ")}${C.fg}${pad(sd.minutes + "min", 6)}${R}` +
    `  ${dim("Regime ")}${C.fg}${regime}${R}`
  );
  // Risk
  if (rm.stopLoss != null) {
    lines.push(
      `${dim("  SL ")}${C.red}${pad(num(rm.stopLoss, 4), 12)}${R}` +
      `  ${dim("TP1 ")}${C.green}${pad(num(rm.tp1, 4), 12)}${R}`
    );
    lines.push(
      `${dim("  TP2 ")}${C.green}${pad(num(rm.tp2, 4), 12)}${R}` +
      `  ${dim("TP3 ")}${C.green}${pad(num(rm.tp3, 4), 12)}${R}`
    );
    if (rm.riskReward != null) {
      lines.push(`${dim("  R/R ")}${C.yellow}${num(rm.riskReward, 2)}${R}  ${dim("Invalidation ")}${C.red}${num(rm.invalidation, 4)}${R}`);
    }
  } else {
    lines.push(`${dim("  Risk  ")}${C.muted}No valid entry data${R}`);
  }
  // Market detections (compact)
  const flags = [];
  if (whale?.detected) flags.push(green("WHALE"));
  if (sweep?.detected) flags.push(sweep.side === "LONG" ? green("SWEEP+" ) : sweep.side === "SHORT" ? red("SWEEP-") : yellow("SWEEP?"));
  if (absorption?.detected) flags.push(absorption.type === "BUY_ABSORPTION" ? green("BUY-ABS") : absorption.type === "SELL_ABSORPTION" ? red("SELL-ABS") : yellow("ABS?"));
  if (momentum && (momentum.buyer > 30 || momentum.seller > 30)) {
    flags.push(momentum.buyer > momentum.seller ? green("BUY-MOM") : red("SELL-MOM"));
  }
  if (flags.length) lines.push(`${dim("  Detect ")}${flags.join(" ")}`);
  // Reasons (first 2)
  if (entry.reasons && entry.reasons.length) {
    const r = entry.reasons.slice(0, 2).map(x => truncate(x, inner - 8)).join(" · ");
    lines.push(`${dim("  Note  ")}${C.g4}${r}${R}`);
  }
  // Expiry
  if (sig.timestamp) {
    const expMin = sd.minutes ? sd.minutes * 3 : 30;
    lines.push(`${dim("  Expire ")}${C.g3}+${expMin}min from creation${R}`);
  }
  // Confidence breakdown (expandable)
  const brk = st.breakdown || {};
  const topFactors = Object.entries(brk)
    .filter(([, v]) => v > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([k, v]) => `${truncate(k, 14)}:${Math.round(v)}`)
    .join("  ");
  if (topFactors) lines.push(`${dim("  Factors ")}${C.g3}${topFactors}${R}`);

  return box(lines, { width: cw - 4, title: `#${idx} ${sig.symbol || "?"}`, titleColor: dirColor, padding: 0 });
}

// ─── Panel ────────────────────────────────────────────────────────────
function GOATXLogoFrame(phase = 0) {
  const glyphs = [
    ["01111", "10000", "10111", "10001", "01111"],
    ["01110", "10001", "10001", "10001", "01110"],
    ["01110", "10001", "11111", "10001", "10001"],
    ["11111", "00100", "00100", "00100", "00100"],
    ["10001", "01010", "00100", "01010", "10001"]
  ];

  const rawRows = Array.from({ length: 5 }, (_, y) =>
    "  " + glyphs.map(g =>
      g[y].replace(/1/g, "█").replace(/0/g, " ")
    ).join("  ")
  );

  return rawRows.map((raw, y) =>
    raw.split("").map((ch, x) => {
      if (ch !== "█") return ch;

      const t = y / 4;
      const base = [
        Math.round(112 + (24 - 112) * t),
        Math.round(230 + (76 - 230) * t),
        Math.round(255 + (190 - 255) * t)
      ];

      const pulseX = (phase * 4) % raw.length;
      const distance = Math.abs(x - pulseX);
      const glow = distance <= 2 ? (3 - distance) / 3 : 0;
      const rgb = base.map(v =>
        Math.min(255, Math.round(v + (255 - v) * glow * 0.8))
      );

      return `\x1b[1;38;2;${rgb.join(";")}m█\x1b[0m`;
    }).join("")
  );
}

function GOATXClock() {
  const now = new Date();
  return now.toLocaleDateString("en-GB", {
    timeZone: "UTC"
  }) + "  " + now.toLocaleTimeString("en-GB", {
    timeZone: "UTC",
    hour12: false
  }) + " UTC";
}

function panel(phase = 0) {
  const width = Math.max(32, process.stdout.columns || 48);
  const health = checkSnapshots();
  const inner = width - 4;

  const fit = (v, n) => {
    const x = String(v);
    return x.length > n ? x.slice(0, Math.max(0, n - 1)) + "…" : x;
  };

  const border = "\x1b[38;2;75;119;205m";
  const top = "╭" + "─".repeat(width - 2) + "╮";
  const bottom = "╰" + "─".repeat(width - 2) + "╯";

  const row = value =>
    border + "│\x1b[0m " + fit(value, inner).padEnd(inner) +
    " " + border + "│\x1b[0m";

  const lines = [
    ...GOATXLogoFrame(phase),
    "\x1b[1;38;2;87;205;255m  GOATX FUTURES INTELLIGENCE\x1b[0m" +
      `\x1b[2m  v${GOATX_VERSION}\x1b[0m`,
    "\x1b[38;2;125;145;174m  " + GOATXClock() + "\x1b[0m",
    border + "  " + "─".repeat(width - 4) + "\x1b[0m",
    border + top + "\x1b[0m",
    row("AUTHOR"),
    row("Name   : SAINT"),
    row("IG     : @smnalfrz"),
    row("Report : smnalfrz@gmail.com"),
    border + bottom + "\x1b[0m",
    "",
    "\x1b[1;38;2;130;190;255m  SYSTEM MONITOR\x1b[0m"
  ];

  // Full labels, no truncation: label column sized to the longest label.
  const labelW = Math.max(0, ...health.results.map(r => String(r.label).length));
  const items = health.results.map(r => {
    const dot = r.status === "ok"
      ? "\x1b[32m●\x1b[0m"
      : r.status === "stale"
        ? "\x1b[33m●\x1b[0m"
        : "\x1b[31m●\x1b[0m";

    const label = String(r.label).toUpperCase().padEnd(labelW);
    const count = String(r.count).padStart(3);
    return `${dot} ${label} ${count}`;
  });

  // Two-column grid on wide terminals, single column when narrow (< 70).
  if (width < 70) {
    for (const item of items) lines.push("  " + item);
  } else {
    for (let i = 0; i < items.length; i += 2) {
      lines.push("  " + (items[i] || "") + "   " + (items[i + 1] || ""));
    }
  }

  lines.push(
    `  \x1b[32m●\x1b[0m Active: ${health.activeCount}  \x1b[90mHistory: ${health.historyCount}\x1b[0m`,
    "",
    "\x1b[1;38;2;130;190;255m  MAIN MENU\x1b[0m"
  );

  for (const [key, title, desc] of menu) {
    const kc = key.length > 1 ? "165;135;255" : "70;210;255";
    const prefix = `  [${key}] `;
    lines.push(
      `\x1b[38;2;${kc}m${prefix}\x1b[0m\x1b[1m${fit(title, width - prefix.length)}\x1b[0m`
    );
    if (desc) {
      lines.push(`\x1b[2m      ${fit(desc, Math.max(0, width - 6))}\x1b[0m`);
    }
  }

  lines.push(
    "",
    `  \x1b[38;2;165;135;255mMULTI RUN\x1b[0m  1,3,6,8   ` +
      `\x1b[36m[R]\x1b[0m Refresh  \x1b[31m[Q]\x1b[0m Exit`,
    "\x1b[38;2;225;190;80m  OBSERVATION ONLY — NOT A TRADE EXECUTOR\x1b[0m"
  );

  process.stdout.write("\x1b[2J\x1b[H");
  process.stdout.write(lines.join("\n") + "\n");
  process.stdout.write("\x1b[?25h");
}

// ─── Runner ───────────────────────────────────────────────────────────
function run(file, label, args = []) {
  return new Promise(resolve => {
    const cmd = `node node_modules/.bin/tsx ${file}`;
    // Use node directly for compiled JS if tsx unavailable
    const nodeFile = file.replace(/\.ts$/, ".js");
    const actualCmd = fs.existsSync(path.join(ROOT, nodeFile))
      ? `node ${nodeFile}`
      : cmd;

    console.log(color(`\n▶ ${label}`, C.accent));
    console.log(dim("  Running " + file + "..."));

    const child = spawn("bash", ["-c", actualCmd + (args.length ? " " + args.join(" ") : "")], {
      cwd: ROOT,
      stdio: "inherit",
    });

    let interrupted = false;
    const stop = () => { interrupted = true; child.kill("SIGTERM"); };
    process.on("SIGINT", stop);

    child.on("error", err => {
      console.log(color("  RUN ERROR: " + err.message, C.red));
      process.removeListener("SIGINT", stop);
      resolve();
    });

    child.on("close", code => {
      process.removeListener("SIGINT", stop);
      if (interrupted) {
        console.log(color("\n  MODULE STOPPED", C.yellow));
      } else if (code === 0) {
        console.log(green("\n  ✓ COMPLETED"));
      } else {
        console.log(red("\n  EXIT CODE: " + code));
      }
      resolve();
    });
  });
}

async function execute(choice) {
  for (const [file, label, args] of modules[choice]) {
    await run(file, label, args || []);
  }
}

function parseInput(s) {
  return s.trim().split(/[,\s/]+/).filter(Boolean);
}

// ─── Signal Dashboard (option 8) ─────────────────────────────────────
function showSignalDashboard() {
  const snap = lastLine("signal-intelligence.jsonl");
  if (!snap || !snap.signals || !snap.signals.length) {
    console.log("\n  No signal intelligence data yet.");
    console.log("  Run option [8] to generate signal analysis.\n");
    return;
  }
  console.log(`\n  ${accent("SIGNAL INTELLIGENCE DASHBOARD")}`);
  console.log(`  ${dim(`${snap.signals.length} analyses · generated ${timeAgo(snap.generatedAt)}`)}\n`);
  const cards = snap.signals.slice(0, 12).map((s, i) => signalCard(s, i + 1));
  for (const card of cards) {
    console.log(card);
    console.log();
  }
}

// ─── Main ─────────────────────────────────────────────────────────────
function askWithLiveTimer(rl, promptText) {
  return new Promise(resolve => {
    const timer = setInterval(() => {
      process.stdout.write(
        "\x1b[s\x1b[7;3H" + GOATXClock() + "\x1b[K\x1b[u"
      );
    }, 1000);

    rl.question(promptText, answer => {
      clearInterval(timer);
      resolve(answer);
    });
  });
}


async function verifyLicense(rl) {
  const fs = require("fs");
  const path = require("path");
  const crypto = require("crypto");
  const licenseFile = path.join(__dirname, ".goatx-license");

  // SHA-256 hash of the license key. Only the hash is stored in source —
  // the key itself never appears here, so reading this file does not
  // reveal it. To rotate the key, replace this hash and issue a new key.
  // NOTE: license files written by older versions hold the old literal
  // key, not a hash, so they no longer match and the user is re-prompted.
  const LICENSE_HASH = "a7f6f228c56c248ac706f246efd8e000dc7b65c34e9b87fdb4d898faeefdb858";

  const hashKey = (k) => crypto.createHash("sha256").update(k.trim()).digest("hex");

  if (fs.existsSync(licenseFile) &&
      fs.readFileSync(licenseFile, "utf8").trim() === LICENSE_HASH) {
    return true;
  }

  console.clear();
  console.log("\n  GOATX ACCESS VERIFICATION\n");
  console.log("  Contact: smnalfrz@gmail.com\n");

  const key = await new Promise(resolve => {
    rl.question("  ENTER LICENSE KEY > ", resolve);
  });

  if (hashKey(key) !== LICENSE_HASH) {
    console.log("\n  INVALID LICENSE KEY.");
    return false;
  }

  fs.writeFileSync(licenseFile, LICENSE_HASH, { mode: 0o600 });
  console.log("\n  ACCESS GRANTED.");
  await new Promise(r => setTimeout(r, 1000));
  return true;
}

async function main() {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  if (!(await verifyLicense(rl))) {
    rl.close();
    process.exitCode = 1;
    return;
  }

  while (true) {
    panel();

    const input = await askWithLiveTimer(
      rl,
      color("\n  GOATX2", C.accent + B) + color(" > ", C.fg)
    );

    const raw = input.trim().toLowerCase();

    if (!raw || raw === "r") continue;

    if (["q", "0", "exit", "quit"].includes(raw)) {
      process.stdout.write("\x1b[2J\x1b[H");
      console.log(green("\n  GOATX2 SESSION CLOSED.\n"));
      process.stdout.write(`\x1b[?25h`);
      break;
    }

    // Dashboard shortcut: 'd'
    if (raw === "d") {
      showSignalDashboard();
      await new Promise(r => rl.question(dim("\n  ENTER = DASHBOARD"), r));
      continue;
    }

    const choices = parseInput(raw);
    const invalid = choices.filter(x => !modules[x]);

    if (invalid.length) {
      console.log(red("  INVALID: " + invalid.join(", ")));
      await new Promise(r => rl.question("  ENTER untuk kembali...", r));
      continue;
    }

    for (const choice of choices) {
      await execute(choice);
    }

    // If signal-intelligence ran (choice 8), show dashboard
    if (choices.includes("8")) {
      showSignalDashboard();
    }

    await new Promise(r =>
      rl.question(color("\n  ENTER = DASHBOARD", C.muted), r)
    );
  }

  rl.close();
}

main().catch(err => {
  console.error("GOATX2 FATAL:", err);
  process.stdout.write(`\x1b[?25h`);
  process.exitCode = 1;
});
