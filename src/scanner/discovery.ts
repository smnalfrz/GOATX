import axios from "axios";
import { BINANCE_API, FUTURES_API_VERSION } from "../binance-client";
import { isEligibleFuturesUsdt } from "./market-filter";

const API = BINANCE_API;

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

const paint = (value: string, tone: string) =>
  tone + value + UI.reset;

function compact(n: number): string {
  if (n >= 1e9) return (n / 1e9).toFixed(2) + "B";
  if (n >= 1e6) return (n / 1e6).toFixed(2) + "M";
  if (n >= 1e3) return (n / 1e3).toFixed(2) + "K";
  return n.toFixed(0);
}

async function main() {
  console.log("");
  console.log(paint("  GOATX / MARKET DISCOVERY", UI.cyan + UI.bold));
  console.log(paint("  BINANCE USDⓈ-M FUTURES · USDT UNIVERSE", UI.gray));

  try {
    const [infoRes, tickerRes] = await Promise.all([
      axios.get(`${API}${FUTURES_API_VERSION}/exchangeInfo`, {
        timeout: 20000
      }),
      axios.get(`${API}${FUTURES_API_VERSION}/ticker/24hr`, {
        timeout: 20000
      })
    ]);

    const info = infoRes.data;
    const ticker = tickerRes.data;

    if (
      !Array.isArray(info.symbols) ||
      !Array.isArray(ticker)
    ) {
      throw new Error("Invalid Binance API response");
    }

    const eligibleSymbols = new Set(
      info.symbols
        .filter((s: any) => isEligibleFuturesUsdt(s))
        .map((s: any) => s.symbol)
    );

    const markets = ticker
      .filter((t: any) => eligibleSymbols.has(t.symbol))
      .map((t: any) => ({
        symbol: t.symbol,
        price: Number(t.lastPrice),
        change24h: Number(t.priceChangePercent),
        quoteVolume: Number(t.quoteVolume),
        trades: Number(t.count)
      }))
      .filter((t: any) =>
        Number.isFinite(t.price) &&
        Number.isFinite(t.change24h) &&
        Number.isFinite(t.quoteVolume) &&
        Number.isFinite(t.trades) &&
        t.price > 0 &&
        t.quoteVolume >= 0 &&
        t.trades >= 0
      )
      .sort(
        (a: any, b: any) =>
          b.quoteVolume - a.quoteVolume
      );

    const top = markets.slice(0, 20);
    const bullish = top.filter((x: any) => x.change24h > 0).length;
    const bearish = top.filter((x: any) => x.change24h < 0).length;

    console.log(
      "  " + paint(`UNIVERSE ${markets.length} PAIRS`, UI.white + UI.bold) +
      "  " + paint("TOP 20", UI.cyan)
    );
    console.log(
      "  " + paint(`▲ ${bullish} BULL`, UI.green) +
      "  " + paint(`▼ ${bearish} BEAR`, UI.red)
    );
    console.log(paint("  ──────────────────────────────", UI.gray));

    for (let i = 0; i < top.length; i++) {
      const x = top[i];
      const up = x.change24h >= 0;
      const tone = up ? UI.green : UI.red;
      const tag = up ? "UP" : "DOWN";
      const sign = x.change24h > 0 ? "+" : "";
      const symbol = x.symbol.replace(/USDT$/, "");

      console.log(
        "  " +
        paint(tag.padEnd(4), tone) + " " +
        paint(symbol.padEnd(12), UI.white + UI.bold) +
        " " + paint(
          (sign + x.change24h.toFixed(2) + "%").padStart(8),
          tone
        )
      );

      console.log(
        "       " +
        paint("VOL ", UI.gray) +
        paint("$" + compact(x.quoteVolume), UI.cyan) +
        "  " +
        paint("TRADES ", UI.gray) +
        paint(compact(x.trades), UI.white)
      );
    }

    console.log(paint("  ──────────────────────────────", UI.gray));
    console.log("  " + paint("OBSERVATION ONLY", UI.yellow));
    console.log("  " + paint("24H MOMENTUM · NOT AN ENTRY SIGNAL", UI.gray));
    console.log("");

  } catch (error: any) {
    console.log(
      "\n  " + paint("DISCOVERY FAILED", UI.red),
      error.response?.data?.msg ?? error.message
    );
  }
}

main();
