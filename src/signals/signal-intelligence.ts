import * as fs from "node:fs";
import * as path from "node:path";
import axios from "axios";
import { BINANCE_API, FUTURES_API_VERSION } from "../binance-client";
import { registerSignal } from "./signal-lifecycle";
import { accent, bold, green, moduleHeader, muted, red, table, yellow } from "../ui/theme";

const SNAPSHOT_DIR = path.resolve("data/snapshots");
const STATE_DIR = path.resolve("data/state");

type Row = any;

function latest(file: string): Row | null {
  try {
    const fullPath = path.join(SNAPSHOT_DIR, file);
    if (!fs.existsSync(fullPath)) return null;
    const lines = fs.readFileSync(fullPath, "utf8")
      .trim().split(/\r?\n/).filter(Boolean);
    return lines.length ? JSON.parse(lines[lines.length - 1]) : null;
  } catch {
    return null;
  }
}

function age(value: any): number {
  const n = typeof value === "number" ? value : Date.parse(value);
  return Number.isFinite(n) ? Math.max(0, Date.now() - n) : Infinity;
}

function finite(value: any): boolean {
  return typeof value === "number" && Number.isFinite(value);
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function round(value: number, decimals = 2): number {
  const factor = Math.pow(10, decimals);
  return Math.round(value * factor) / factor;
}

function roundPrice(value: number): number {
  if (!Number.isFinite(value) || value === 0) return value;
  const decimals = Math.max(2, Math.min(12, Math.ceil(-Math.log10(Math.abs(value))) + 4));
  const factor = Math.pow(10, decimals);
  return Math.round(value * factor) / factor;
}

interface ConfluenceRow {
  symbol: string;
  confluenceScore: number;
  directionalIndex: number;
  bias: string;
  components: {
    volume: number;
    tradeFlow: number;
    cvd: number;
    orderbook: number;
    persistence: number;
    liquidityQuality: number;
  };
  evidence: {
    volumeRatio: number;
    buyRatio: number;
    tradeNet: number;
    cvd: number;
    cvdDeltaPercent: number;
    cvdClassification: string;
    orderbookImbalance: number;
    persistenceImbalance: number;
    spreadBps: number;
    quoteVolume24h: number;
    liquidity: string;
  };
  persistence: {
    bidWalls: number;
    askWalls: number;
    bidAverageSeconds: number;
    askAverageSeconds: number;
    wallBalance: number;
    persistenceFactor: number;
  };
  warnings: string[];
  dataQuality: string;
}

interface CVDRow {
  symbol: string;
  trades: number;
  buyTrades: number;
  sellTrades: number;
  buyQuote: number;
  sellQuote: number;
  totalQuote: number;
  cvd: number;
  deltaPercent: number;
  firstPrice: number;
  lastPrice: number;
  priceChangePercent: number;
  classification: string;
  complete: boolean;
}

interface TradeFlowRow {
  symbol: string;
  trades: number;
  buy: number;
  sell: number;
  net: number;
  buyRatio: number;
  priceChange: number;
  status: string;
  complete: boolean;
}

interface OrderbookRow {
  symbol: string;
  bestBid: number;
  bestAsk: number;
  midPrice: number;
  spreadBps: number;
  bidDepth1: number;
  askDepth1: number;
  imbalance1: number | null;
  liquidity: string;
}

interface PersistenceRow {
  symbol: string;
  imbalance1: number | null;
  bidWalls: Array<{ price: number; persistenceSeconds: number; consecutiveObservations: number }>;
  askWalls: Array<{ price: number; persistenceSeconds: number; consecutiveObservations: number }>;
}

async function fetchCurrentPrice(symbol: string): Promise<{ price: number; observedAt: number } | null> {
  try {
    const response = await axios.get(
      `${BINANCE_API}${FUTURES_API_VERSION}/ticker/price`,
      { params: { symbol }, timeout: 10000 }
    );
    const price = Number(response.data?.price);
    if (Number.isFinite(price) && price > 0) {
      return { price, observedAt: Date.now() };
    }
  } catch {}
  return null;
}

async function fetchRecentKlines(symbol: string, interval: string = "5m", limit: number = 20): Promise<Array<{ open: number; high: number; low: number; close: number; volume: number; closeTime: number }> | null> {
  try {
    const response = await axios.get(
      `${BINANCE_API}${FUTURES_API_VERSION}/klines`,
      { params: { symbol, interval, limit }, timeout: 10000 }
    );
    if (Array.isArray(response.data)) {
      return response.data.map((k: any) => ({
        open: Number(k[1]),
        high: Number(k[2]),
        low: Number(k[3]),
        close: Number(k[4]),
        volume: Number(k[5]),
        closeTime: Number(k[6])
      })).filter(k => finite(k.open) && finite(k.high) && finite(k.low) && finite(k.close));
    }
  } catch {}
  return null;
}

function detectMarketRegime(klines: Array<{ open: number; high: number; low: number; close: number }>): "TRENDING" | "RANGING" | "CHOPPY" {
  if (!klines || klines.length < 10) return "CHOPPY";
  
  const closes = klines.map(k => k.close);
  const highs = klines.map(k => k.high);
  const lows = klines.map(k => k.low);
  
  const atrSum = closes.reduce((sum, _, i) => {
    if (i === 0) return sum;
    const tr = Math.max(
      highs[i] - lows[i],
      Math.abs(highs[i] - closes[i-1]),
      Math.abs(lows[i] - closes[i-1])
    );
    return sum + tr;
  }, 0);
  const atr = atrSum / Math.max(1, closes.length - 1);
  const avgClose = closes.reduce((a, b) => a + b, 0) / closes.length;
  const atrRatio = atr / avgClose;
  
  const direction = closes[closes.length - 1] - closes[0];
  const absDirection = Math.abs(direction);
  const totalRange = Math.max(...highs) - Math.min(...lows);
  
  if (totalRange === 0) return "CHOPPY";
  
  const trendStrength = absDirection / totalRange;
  
  if (trendStrength > 0.6 && atrRatio > 0.002) return "TRENDING";
  if (trendStrength < 0.3 && atrRatio < 0.01) return "RANGING";
  return "CHOPPY";
}

function detectWhaleActivity(tradeFlow: TradeFlowRow, cvd: CVDRow): { detected: boolean; confidence: number; details: string } {
  if (!tradeFlow || !cvd) return { detected: false, confidence: 0, details: "Missing data" };
  
  const netVolume = tradeFlow.net;
  const cvdValue = cvd.cvd;
  const totalVolume = tradeFlow.buy + tradeFlow.sell;
  
  if (totalVolume === 0) return { detected: false, confidence: 0, details: "Zero volume" };
  
  const alignment = Math.sign(netVolume) === Math.sign(cvdValue);
  const volumeConcentration = Math.max(Math.abs(tradeFlow.buy), Math.abs(tradeFlow.sell)) / totalVolume;
  
  let confidence = 0;
  if (alignment) confidence += 30;
  if (volumeConcentration > 0.7) confidence += 25;
  if (cvd.complete && cvd.trades >= 50) confidence += 20;
  if (Math.abs(cvd.deltaPercent) > 30) confidence += 25;
  
  return {
    detected: confidence >= 50,
    confidence: clamp(confidence, 0, 100),
    details: `Alignment: ${alignment}, Concentration: ${(volumeConcentration*100).toFixed(1)}%, CVD: ${cvd.deltaPercent.toFixed(1)}%`
  };
}

function detectLiquiditySweep(orderbook: OrderbookRow, persistence: PersistenceRow, klines: Array<{ high: number; low: number; close: number }> | null): { detected: boolean; side: "LONG" | "SHORT" | "NONE"; confidence: number; details: string } {
  if (!orderbook || !persistence) return { detected: false, side: "NONE", confidence: 0, details: "Missing data" };
  
  const bidWalls = persistence.bidWalls?.filter(w => w.consecutiveObservations >= 2) || [];
  const askWalls = persistence.askWalls?.filter(w => w.consecutiveObservations >= 2) || [];
  
  let confidence = 0;
  let side: "LONG" | "SHORT" | "NONE" = "NONE";
  
  if (bidWalls.length > askWalls.length && orderbook.imbalance1 !== null && orderbook.imbalance1 > 20) {
    side = "LONG";
    confidence += 30;
    if (bidWalls.some(w => w.persistenceSeconds > 120)) confidence += 20;
  } else if (askWalls.length > bidWalls.length && orderbook.imbalance1 !== null && orderbook.imbalance1 < -20) {
    side = "SHORT";
    confidence += 30;
    if (askWalls.some(w => w.persistenceSeconds > 120)) confidence += 20;
  }
  
  if (klines && klines.length >= 3) {
    const recentLow = Math.min(...klines.slice(-3).map(k => k.low));
    const recentHigh = Math.max(...klines.slice(-3).map(k => k.high));
    const currentPrice = klines[klines.length - 1].close;
    
    if (side === "LONG" && currentPrice - recentLow < (recentHigh - recentLow) * 0.15) confidence += 25;
    if (side === "SHORT" && recentHigh - currentPrice < (recentHigh - recentLow) * 0.15) confidence += 25;
  }
  
  return {
    detected: confidence >= 45,
    side,
    confidence: clamp(confidence, 0, 100),
    details: `Bid walls: ${bidWalls.length}, Ask walls: ${askWalls.length}, Imbalance: ${orderbook.imbalance1?.toFixed(1) ?? "N/A"}%`
  };
}

function detectCVDAbsorption(cvd: CVDRow): { detected: boolean; type: "BUY_ABSORPTION" | "SELL_ABSORPTION" | "NONE"; confidence: number; details: string } {
  if (!cvd || !cvd.complete) return { detected: false, type: "NONE", confidence: 0, details: "Incomplete CVD data" };
  
  if (cvd.classification === "BUY_ABSORPTION_CANDIDATE") {
    return { detected: true, type: "BUY_ABSORPTION", confidence: 75, details: `CVD: ${cvd.cvd.toFixed(0)}, Delta: ${cvd.deltaPercent.toFixed(1)}%, Price: ${cvd.priceChangePercent.toFixed(3)}%` };
  }
  if (cvd.classification === "SELL_ABSORPTION_CANDIDATE") {
    return { detected: true, type: "SELL_ABSORPTION", confidence: 75, details: `CVD: ${cvd.cvd.toFixed(0)}, Delta: ${cvd.deltaPercent.toFixed(1)}%, Price: ${cvd.priceChangePercent.toFixed(3)}%` };
  }
  return { detected: false, type: "NONE", confidence: 0, details: `Classification: ${cvd.classification}` };
}

function detectFalseBreakout(klines: Array<{ high: number; low: number; close: number; open: number }>, orderbook: OrderbookRow): { detected: boolean; direction: "UP" | "DOWN" | "NONE"; confidence: number; details: string } {
  if (!klines || klines.length < 5 || !orderbook) return { detected: false, direction: "NONE", confidence: 0, details: "Insufficient data" };
  
  const last = klines[klines.length - 1];
  const prev = klines[klines.length - 2];
  const highs = klines.slice(-5).map(k => k.high);
  const lows = klines.slice(-5).map(k => k.low);
  const maxHigh = Math.max(...highs);
  const minLow = Math.min(...lows);
  
  let confidence = 0;
  let direction: "UP" | "DOWN" | "NONE" = "NONE";
  
  if (last.high >= maxHigh * 0.999 && last.close < last.open && last.close < prev.close) {
    direction = "UP";
    confidence += 40;
    if (orderbook.imbalance1 !== null && orderbook.imbalance1 < -10) confidence += 25;
  } else if (last.low <= minLow * 1.001 && last.close > last.open && last.close > prev.close) {
    direction = "DOWN";
    confidence += 40;
    if (orderbook.imbalance1 !== null && orderbook.imbalance1 > 10) confidence += 25;
  }
  
  return {
    detected: confidence >= 50,
    direction,
    confidence: clamp(confidence, 0, 100),
    details: `High: ${last.high}, Low: ${last.low}, Close: ${last.close}, Open: ${last.open}, OB Imbalance: ${orderbook.imbalance1?.toFixed(1) ?? "N/A"}%`
  };
}

function detectMomentum(tradeFlow: TradeFlowRow, cvd: CVDRow, klines: Array<{ close: number }>): { buyer: number; seller: number; details: string } {
  let buyerMomentum = 0;
  let sellerMomentum = 0;
  
  if (tradeFlow) {
    if (tradeFlow.buyRatio > 0.6) buyerMomentum += (tradeFlow.buyRatio - 0.5) * 100;
    else if (tradeFlow.buyRatio < 0.4) sellerMomentum += (0.5 - tradeFlow.buyRatio) * 100;
  }
  
  if (cvd && cvd.complete) {
    buyerMomentum += Math.max(0, cvd.deltaPercent) * 0.5;
    sellerMomentum += Math.max(0, -cvd.deltaPercent) * 0.5;
  }
  
  if (klines && klines.length >= 3) {
    const recentChange = (klines[klines.length - 1].close - klines[klines.length - 3].close) / klines[klines.length - 3].close * 100;
    if (recentChange > 0) buyerMomentum += recentChange * 5;
    else sellerMomentum += -recentChange * 5;
  }
  
  return {
    buyer: round(buyerMomentum, 1),
    seller: round(sellerMomentum, 1),
    details: `TF buyRatio: ${tradeFlow?.buyRatio?.toFixed(2) ?? "N/A"}, CVD delta: ${cvd?.deltaPercent?.toFixed(1) ?? "N/A"}%`
  };
}

function detectReversalPotential(confluence: ConfluenceRow, klines: Array<{ high: number; low: number; close: number; open: number }>): { detected: boolean; direction: "LONG" | "SHORT" | "NONE"; confidence: number; details: string } {
  if (!confluence || !klines || klines.length < 10) return { detected: false, direction: "NONE", confidence: 0, details: "Insufficient data" };
  
  const last = klines[klines.length - 1];
  const recentHighs = klines.slice(-10).map(k => k.high);
  const recentLows = klines.slice(-10).map(k => k.low);
  const maxHigh = Math.max(...recentHighs);
  const minLow = Math.min(...recentLows);
  
  let confidence = 0;
  let direction: "LONG" | "SHORT" | "NONE" = "NONE";
  
  const nearLow = (last.close - minLow) / (maxHigh - minLow) < 0.2;
  const nearHigh = (maxHigh - last.close) / (maxHigh - minLow) < 0.2;
  
  if (nearLow && confluence.directionalIndex > 10) {
    direction = "LONG";
    confidence += 35;
    if (confluence.bias === "BULLISH BIAS") confidence += 15;
    if (confluence.evidence.cvdDeltaPercent < -15 && confluence.evidence.tradeNet > 0) confidence += 20; // Divergence
  } else if (nearHigh && confluence.directionalIndex < -10) {
    direction = "SHORT";
    confidence += 35;
    if (confluence.bias === "BEARISH BIAS") confidence += 15;
    if (confluence.evidence.cvdDeltaPercent > 15 && confluence.evidence.tradeNet < 0) confidence += 20; // Divergence
  }
  
  return {
    detected: confidence >= 50,
    direction,
    confidence: clamp(confidence, 0, 100),
    details: `Pos in range: ${((last.close - minLow) / (maxHigh - minLow) * 100).toFixed(1)}%, DirIndex: ${confluence.directionalIndex.toFixed(1)}`
  };
}

function computeSmartEntry(
  confluence: ConfluenceRow,
  orderbook: OrderbookRow,
  persistence: PersistenceRow,
  currentPrice: number,
  klines: Array<{ high: number; low: number; close: number }> | null
): { direction: "LONG" | "SHORT" | "NONE"; entryZone: { low: number; high: number } | null; idealPrice: number | null; status: "CONFIRMED" | "WAIT"; reasons: string[] } {
  const reasons: string[] = [];
  
  if (!confluence || confluence.dataQuality !== "COMPLETE") {
    reasons.push("Incomplete confluence data");
    return { direction: "NONE", entryZone: null, idealPrice: null, status: "WAIT", reasons };
  }
  
  const dirIndex = confluence.directionalIndex;
  let direction: "LONG" | "SHORT" | "NONE" = "NONE";
  
  if (dirIndex >= 15) direction = "LONG";
  else if (dirIndex <= -15) direction = "SHORT";
  else {
    reasons.push(`Directional index ${dirIndex.toFixed(1)} below threshold`);
    return { direction: "NONE", entryZone: null, idealPrice: null, status: "WAIT", reasons };
  }
  
  if (!orderbook || orderbook.imbalance1 === null) {
    reasons.push("Missing orderbook imbalance");
    return { direction, entryZone: null, idealPrice: null, status: "WAIT", reasons };
  }
  
  const obImbalance = orderbook.imbalance1;
  const obConfirm = (direction === "LONG" && obImbalance > 0) || (direction === "SHORT" && obImbalance < 0);
  if (!obConfirm) {
    reasons.push(`Orderbook imbalance ${obImbalance.toFixed(1)}% conflicts with direction`);
    return { direction, entryZone: null, idealPrice: null, status: "WAIT", reasons };
  }
  
  const bidWalls = persistence?.bidWalls?.filter(w => w.consecutiveObservations >= 1) || [];
  const askWalls = persistence?.askWalls?.filter(w => w.consecutiveObservations >= 1) || [];
  
  let supportLevel: number | null = null;
  let resistanceLevel: number | null = null;
  
  if (direction === "LONG" && bidWalls.length > 0) {
    const strongestBid = bidWalls.reduce((best, w) => 
      w.persistenceSeconds > best.persistenceSeconds ? w : best
    );
    supportLevel = strongestBid.price;
  } else if (direction === "SHORT" && askWalls.length > 0) {
    const strongestAsk = askWalls.reduce((best, w) => 
      w.persistenceSeconds > best.persistenceSeconds ? w : best
    );
    resistanceLevel = strongestAsk.price;
  }
  
  let entryZone: { low: number; high: number } | null = null;
  let idealPrice: number | null = null;
  const atr = klines && klines.length >= 14
    ? klines.slice(-14).reduce((sum, k, i) => {
        if (i === 0) return sum;
        const prevClose = klines[klines.length - 14 + i - 1].close;
        const tr = Math.max(k.high - k.low, Math.abs(k.high - prevClose), Math.abs(k.low - prevClose));
        return sum + tr;
      }, 0) / 13
    : currentPrice * 0.01;
  const maxZoneWidth = atr * 3;
  const minZoneWidth = atr * 0.5;
  
  if (direction === "LONG") {
    let lowerBound = supportLevel ?? currentPrice * 0.998;
    const upperBound = currentPrice * 1.002;
    if (!Number.isFinite(lowerBound) || lowerBound <= 0 || Math.abs(currentPrice - lowerBound) > maxZoneWidth) {
      lowerBound = currentPrice - atr;
      reasons.push(`Support level too far, using ATR fallback: ${lowerBound.toFixed(4)}`);
    } else {
      reasons.push(`Entry zone near support ${lowerBound.toFixed(4)}`);
    }
    const width = upperBound - lowerBound;
    if (width < minZoneWidth) {
      lowerBound = upperBound - minZoneWidth;
      reasons.push(`Zone widened to minimum ${minZoneWidth.toFixed(4)}`);
    }
    entryZone = { low: roundPrice(Math.min(lowerBound, upperBound)), high: roundPrice(Math.max(lowerBound, upperBound)) };
    idealPrice = roundPrice((entryZone.low + entryZone.high) / 2);
  } else {
    const lowerBound = currentPrice * 0.998;
    let upperBound = resistanceLevel ?? currentPrice * 1.002;
    if (!Number.isFinite(upperBound) || upperBound <= 0 || Math.abs(upperBound - currentPrice) > maxZoneWidth) {
      upperBound = currentPrice + atr;
      reasons.push(`Resistance level too far, using ATR fallback: ${upperBound.toFixed(4)}`);
    } else {
      reasons.push(`Entry zone near resistance ${upperBound.toFixed(4)}`);
    }
    const width = upperBound - lowerBound;
    if (width < minZoneWidth) {
      upperBound = lowerBound + minZoneWidth;
      reasons.push(`Zone widened to minimum ${minZoneWidth.toFixed(4)}`);
    }
    entryZone = { low: roundPrice(Math.min(lowerBound, upperBound)), high: roundPrice(Math.max(lowerBound, upperBound)) };
    idealPrice = roundPrice((entryZone.low + entryZone.high) / 2);
  }
  
  if (klines && klines.length >= 3) {
    const lastClose = klines[klines.length - 1].close;
    const priceDiff = Math.abs(lastClose - currentPrice) / currentPrice;
    if (priceDiff > 0.003) {
      reasons.push(`Price moved ${(priceDiff*100).toFixed(2)}% since snapshot`);
    }
  }
  
  if (confluence.warnings.length > 0) {
    reasons.push(...confluence.warnings.slice(0, 2));
  }
  
  return { direction, entryZone, idealPrice, status: "CONFIRMED", reasons };
}

function computeScalpingDuration(
  confluence: ConfluenceRow,
  tradeFlow: TradeFlowRow,
  cvd: CVDRow,
  orderbook: OrderbookRow,
  klines: Array<{ high: number; low: number; close: number; volume: number }> | null,
  regime: "TRENDING" | "RANGING" | "CHOPPY"
): { duration: 5 | 10 | 15 | 30; reasons: string[] } {
  const reasons: string[] = [];
  let score = 0;
  
  if (regime === "TRENDING") score += 10;
  else if (regime === "RANGING") score -= 5;
  else score -= 10;
  reasons.push(`Regime: ${regime} (${regime === "TRENDING" ? "+10" : regime === "RANGING" ? "-5" : "-10"})`);
  
  const atrRatio = klines && klines.length >= 5 
    ? (Math.max(...klines.slice(-5).map(k => k.high)) - Math.min(...klines.slice(-5).map(k => k.low))) / klines[klines.length - 1].close
    : 0;
  if (atrRatio > 0.015) { score += 8; reasons.push(`High volatility (ATR%: ${(atrRatio*100).toFixed(2)}%) +8`); }
  else if (atrRatio > 0.008) { score += 3; reasons.push(`Moderate volatility +3`); }
  else { score -= 5; reasons.push(`Low volatility -5`); }
  
  const volumeRatio = confluence.evidence.volumeRatio;
  if (volumeRatio > 3) { score += 8; reasons.push(`High volume ratio ${volumeRatio.toFixed(2)}x +8`); }
  else if (volumeRatio > 1.5) { score += 4; reasons.push(`Elevated volume +4`); }
  else { score -= 3; reasons.push(`Normal volume -3`); }
  
  const liquidityQuality = confluence.components.liquidityQuality;
  if (liquidityQuality >= 8) { score += 5; reasons.push(`High liquidity quality +5`); }
  else if (liquidityQuality >= 4) { score += 2; reasons.push(`Moderate liquidity +2`); }
  else { score -= 3; reasons.push(`Low liquidity -3`); }
  
  const dirStrength = Math.abs(confluence.directionalIndex);
  if (dirStrength > 30) { score += 8; reasons.push(`Strong direction (${dirStrength.toFixed(1)}) +8`); }
  else if (dirStrength > 15) { score += 3; reasons.push(`Moderate direction +3`); }
  else { score -= 5; reasons.push(`Weak direction -5`); }
  
  const momentum = detectMomentum(tradeFlow, cvd, klines?.map(k => ({ close: k.close })) || []);
  if (momentum.buyer > 30 || momentum.seller > 30) { score += 5; reasons.push(`High momentum +5`); }
  
  let duration: 5 | 10 | 15 | 30;
  if (score >= 25) duration = 5;
  else if (score >= 15) duration = 10;
  else if (score >= 5) duration = 15;
  else duration = 30;
  
  reasons.push(`Total score: ${score} → ${duration}min`);
  return { duration, reasons };
}

function computeRiskManagement(
  direction: "LONG" | "SHORT" | "NONE",
  entryZone: { low: number; high: number } | null,
  idealPrice: number | null,
  confluence: ConfluenceRow,
  orderbook: OrderbookRow,
  klines: Array<{ high: number; low: number; close: number }> | null
): { stopLoss: number | null; tp1: number | null; tp2: number | null; tp3: number | null; riskReward: number | null; invalidation: number | null; warnings: string[] } {
  const warnings: string[] = [];

  if (!entryZone || !idealPrice || !Number.isFinite(idealPrice) || idealPrice <= 0 || direction === "NONE") {
    return { stopLoss: null, tp1: null, tp2: null, tp3: null, riskReward: null, invalidation: null, warnings: ["No valid entry data"] };
  }

  const entryPrice = idealPrice;
  const validKlines = (klines || []).filter(k =>
    Number.isFinite(k.high) && Number.isFinite(k.low) &&
    Number.isFinite(k.close) && k.high >= k.low && k.low > 0
  );

  let atr = entryPrice * 0.01;
  if (validKlines.length >= 14) {
    const recent = validKlines.slice(-14);
    let total = 0;
    for (let i = 1; i < recent.length; i++) {
      const k = recent[i];
      const prevClose = recent[i - 1].close;
      total += Math.max(
        k.high - k.low,
        Math.abs(k.high - prevClose),
        Math.abs(k.low - prevClose)
      );
    }
    const calculated = total / 13;
    if (Number.isFinite(calculated) && calculated > 0) atr = calculated;
    else warnings.push("ATR invalid; using 1% entry fallback");
  } else {
    warnings.push("Insufficient candles; using 1% entry fallback for ATR");
  }

  let stopLoss: number;
  let invalidation: number;
  let risk: number;

  if (direction === "LONG") {
    const supports = validKlines.slice(-20)
      .map(k => k.low)
      .filter(price => price < entryPrice)
      .sort((a, b) => b - a);

    const nearestSupport = supports[0];
    const atrStop = entryPrice - atr * 1.5;
    stopLoss = nearestSupport !== undefined
      ? Math.min(atrStop, nearestSupport - atr * 0.1)
      : atrStop;

    if (!(stopLoss > 0 && stopLoss < entryPrice)) {
      stopLoss = entryPrice - atr * 1.5;
      warnings.push("LONG SL structural fallback applied");
    }

    risk = entryPrice - stopLoss;
    invalidation = entryPrice - atr * 2.5;

    if (!(risk > 0 && Number.isFinite(risk))) {
      return { stopLoss: null, tp1: null, tp2: null, tp3: null, riskReward: null, invalidation: null, warnings: [...warnings, "Invalid LONG risk; targets withheld"] };
    }

    return {
      stopLoss: roundPrice(stopLoss),
      tp1: roundPrice(entryPrice + risk),
      tp2: roundPrice(entryPrice + risk * 2),
      tp3: roundPrice(entryPrice + risk * 3),
      riskReward: 1,
      invalidation: roundPrice(invalidation),
      warnings
    };
  }

  const resistances = validKlines.slice(-20)
    .map(k => k.high)
    .filter(price => price > entryPrice)
    .sort((a, b) => a - b);

  const nearestResistance = resistances[0];
  const atrStop = entryPrice + atr * 1.5;
  stopLoss = nearestResistance !== undefined
    ? Math.max(atrStop, nearestResistance + atr * 0.1)
    : atrStop;

  if (!(stopLoss > entryPrice)) {
    stopLoss = entryPrice + atr * 1.5;
    warnings.push("SHORT SL structural fallback applied");
  }

  risk = stopLoss - entryPrice;
  invalidation = entryPrice + atr * 2.5;

  if (!(risk > 0 && Number.isFinite(risk))) {
    return { stopLoss: null, tp1: null, tp2: null, tp3: null, riskReward: null, invalidation: null, warnings: [...warnings, "Invalid SHORT risk; targets withheld"] };
  }

  return {
    stopLoss: roundPrice(stopLoss),
    tp1: roundPrice(entryPrice - risk),
    tp2: roundPrice(entryPrice - risk * 2),
    tp3: roundPrice(entryPrice - risk * 3),
    riskReward: 1,
    invalidation: roundPrice(invalidation),
    warnings
  };
}

function computeSignalStatus(
  confluence: ConfluenceRow,
  smartEntry: ReturnType<typeof computeSmartEntry>,
  riskMgmt: ReturnType<typeof computeRiskManagement>,
  regime: "TRENDING" | "RANGING" | "CHOPPY"
): { status: "STRONG" | "VALID" | "EARLY" | "WAIT" | "INVALID"; confidence: number; breakdown: Record<string, number> } {
  const breakdown: Record<string, number> = {};
  let score = 0;
  
  if (!confluence || confluence.dataQuality !== "COMPLETE") {
    return { status: "INVALID", confidence: 0, breakdown: { "Data quality": 0 } };
  }
  
  const dirStrength = Math.abs(confluence.directionalIndex);
  breakdown["Directional strength"] = clamp(dirStrength, 0, 100);
  score += clamp(dirStrength / 2, 0, 25);
  
  breakdown["Confluence score"] = confluence.confluenceScore;
  score += confluence.confluenceScore * 0.25;
  
  breakdown["Volume confirmation"] = Math.min(100, confluence.evidence.volumeRatio * 20);
  score += Math.min(20, confluence.evidence.volumeRatio * 4);
  
  const obConfirm = confluence.evidence.orderbookImbalance;
  breakdown["Orderbook alignment"] = Math.max(0, 50 + (smartEntry.direction === "LONG" ? obConfirm : -obConfirm));
  score += Math.max(0, (smartEntry.direction === "LONG" ? obConfirm : -obConfirm) * 0.3);
  
  const cvdAlign = confluence.evidence.cvdDeltaPercent;
  breakdown["CVD alignment"] = Math.max(0, 50 + (smartEntry.direction === "LONG" ? cvdAlign : -cvdAlign) * 1.5);
  score += Math.max(0, (smartEntry.direction === "LONG" ? cvdAlign : -cvdAlign) * 0.2);
  
  if (regime === "TRENDING") { score += 10; breakdown["Trend alignment"] = 80; }
  else if (regime === "RANGING") { score += 0; breakdown["Trend alignment"] = 40; }
  else { score -= 10; breakdown["Trend alignment"] = 20; }
  
  if (smartEntry.status === "CONFIRMED") { score += 10; breakdown["Entry confirmed"] = 80; }
  else { score -= 20; breakdown["Entry confirmed"] = 20; }
  
  if (riskMgmt.riskReward !== null && riskMgmt.riskReward >= 1) { score += 10; breakdown["Risk/Reward"] = 80; }
  else { breakdown["Risk/Reward"] = riskMgmt.riskReward ? riskMgmt.riskReward * 50 : 0; }
  
  const warningPenalty = confluence.warnings.length * 3;
  score -= warningPenalty;
  breakdown["Warnings penalty"] = -warningPenalty;
  
  const finalScore = clamp(round(score), 0, 100);
  
  let status: "STRONG" | "VALID" | "EARLY" | "WAIT" | "INVALID";
  if (finalScore >= 80) status = "STRONG";
  else if (finalScore >= 65) status = "VALID";
  else if (finalScore >= 45) status = "EARLY";
  else if (finalScore >= 25) status = "WAIT";
  else status = "INVALID";
  
  return { status, confidence: finalScore, breakdown };
}

async function generateSignalIntelligence(): Promise<void> {
  console.log("");
  console.log(moduleHeader("GOATX SIGNAL INTELLIGENCE V1"));
  
  const confluenceSnap = latest("market-confluence.jsonl");
  const cvdSnap = latest("cvd-absorption.jsonl");
  const tradeFlowSnap = latest("trade-flow.jsonl");
  const orderbookSnap = latest("orderbook-intelligence.jsonl");
  const persistenceSnap = latest("orderbook-persistence.jsonl");
  
  const required = { confluence: confluenceSnap, cvd: cvdSnap, tradeFlow: tradeFlowSnap, orderbook: orderbookSnap, persistence: persistenceSnap };
  const missing = Object.entries(required).filter(([, v]) => !v).map(([k]) => k);
  
  if (missing.length) {
    console.log("SIGNAL INTELLIGENCE: REJECT");
    console.log("Missing snapshots:", missing.join(", "));
    return;
  }
  
  const confluence = confluenceSnap as { results: ConfluenceRow[] };
  const cvd = cvdSnap as { results: CVDRow[] };
  const tradeFlow = tradeFlowSnap as { results: TradeFlowRow[] };
  const orderbook = orderbookSnap as { results: OrderbookRow[] };
  const persistence = persistenceSnap as { results: PersistenceRow[] };
  
  const cvdMap = new Map(cvd.results.map(r => [r.symbol, r]));
  const tfMap = new Map(tradeFlow.results.map(r => [r.symbol, r]));
  const obMap = new Map(orderbook.results.map(r => [r.symbol, r]));
  const persMap = new Map(persistence.results.map(r => [r.symbol, r]));
  
  console.log(`Analyzing ${confluence.results.length} candidates...`);
  
  const signals: any[] = [];
  
  for (const c of confluence.results) {
    const symbol = c.symbol;
    const cvdRow = cvdMap.get(symbol);
    const tfRow = tfMap.get(symbol);
    const obRow = obMap.get(symbol);
    const persRow = persMap.get(symbol);
    
    if (!cvdRow || !tfRow || !obRow || !persRow) continue;
    
    const priceData = await fetchCurrentPrice(symbol);
    if (!priceData) continue;
    
    const klines = await fetchRecentKlines(symbol, "5m", 30);
    const regime = detectMarketRegime(klines?.map(k => ({ open: k.open, high: k.high, low: k.low, close: k.close })) || []);
    
    const whale = detectWhaleActivity(tfRow, cvdRow);
    const sweep = detectLiquiditySweep(obRow, persRow, klines);
    const absorption = detectCVDAbsorption(cvdRow);
    const falseBreakout = detectFalseBreakout(klines?.map(k => ({ high: k.high, low: k.low, close: k.close, open: k.open })) || [], obRow);
    const momentum = detectMomentum(tfRow, cvdRow, klines?.map(k => ({ close: k.close })) || []);
    const reversal = detectReversalPotential(c, klines?.map(k => ({ high: k.high, low: k.low, close: k.close, open: k.open })) || []);
    
    const smartEntry = computeSmartEntry(c, obRow, persRow, priceData.price, klines);
    const scalping = computeScalpingDuration(c, tfRow, cvdRow, obRow, klines, regime);
    const risk = computeRiskManagement(smartEntry.direction, smartEntry.entryZone, smartEntry.idealPrice, c, obRow, klines);
    const status = computeSignalStatus(c, smartEntry, risk, regime);
    
    const marketDetections = {
      whaleActivity: whale,
      liquiditySweep: sweep,
      cvdAbsorption: absorption,
      falseBreakout: falseBreakout,
      momentum,
      reversalPotential: reversal,
      marketRegime: regime
    };
    
    const signal = {
      symbol,
      timestamp: Date.now(),
      direction: smartEntry.direction,
      entry: {
        zone: smartEntry.entryZone,
        idealPrice: smartEntry.idealPrice,
        status: smartEntry.status,
        reasons: smartEntry.reasons
      },
      scalpingDuration: {
        minutes: scalping.duration,
        reasons: scalping.reasons
      },
      riskManagement: {
        stopLoss: risk.stopLoss,
        tp1: risk.tp1,
        tp2: risk.tp2,
        tp3: risk.tp3,
        riskReward: risk.riskReward,
        invalidation: risk.invalidation,
        warnings: risk.warnings
      },
      signalStatus: {
        status: status.status,
        confidence: status.confidence,
        breakdown: status.breakdown
      },
      marketDetections,
      dataQuality: {
        confluence: c.dataQuality,
        cvdComplete: cvdRow.complete,
        tradeFlowComplete: tfRow.complete,
        orderbookValid: obRow.imbalance1 !== null,
        klinesAvailable: !!klines
      }
    };
    
    signals.push(signal);
  }
  
  signals.sort((a, b) => b.signalStatus.confidence - a.signalStatus.confidence);
  
  fs.mkdirSync(SNAPSHOT_DIR, { recursive: true });
  const outputFile = path.join(SNAPSHOT_DIR, "signal-intelligence.jsonl");
  fs.appendFileSync(outputFile, JSON.stringify({
    version: "SIGNAL_INTELLIGENCE_V1",
    generatedAt: Date.now(),
    analyzed: signals.length,
    signals
  }) + "\n");
  
  let registered = 0;
  for (const signal of signals) {
    try {
      const record = await registerSignal(signal);
      if (record) registered++;
    } catch (error: any) {
      console.error(`Lifecycle registration failed for ${signal.symbol}: ${error.message}`);
    }
  }
  console.log(`Lifecycle: ${registered} new signal(s) registered`);

  console.log("");
  console.log(bold("SIGNAL INTELLIGENCE RESULTS"));
  console.log(`Generated ${signals.length} signal analyses`);

  const topSignals = signals.slice(0, 10);
  console.log(table({
    columns: [
      { header: "DIR" },
      { header: "SYMBOL" },
      { header: "STATUS" },
      { header: "CONF", align: "right" },
      { header: "ENTRY" },
      { header: "ZONE" },
      { header: "IDEAL", align: "right" },
      { header: "SCALP", align: "right" },
      { header: "SL", align: "right" },
      { header: "TP1", align: "right" },
      { header: "TP2", align: "right" },
      { header: "TP3", align: "right" },
      { header: "R/R", align: "right" },
      { header: "REGIME" },
      { header: "DETECTIONS" },
    ],
    rows: topSignals.map((s) => {
      const st = s.signalStatus;
      const dirColored = s.direction === "LONG"
        ? green(s.direction)
        : s.direction === "SHORT"
          ? red(s.direction)
          : muted(s.direction);
      const statusColored = st.status === "STRONG"
        ? green(st.status)
        : st.status === "VALID"
          ? accent(st.status)
          : st.status === "EARLY"
            ? yellow(st.status)
            : st.status === "WAIT"
              ? muted(st.status)
              : red(st.status);
      const confText = String(st.confidence);
      const confColored = st.confidence >= 80
        ? green(confText)
        : st.confidence >= 65
          ? accent(confText)
          : st.confidence >= 45
            ? yellow(confText)
            : red(confText);
      const detections =
        `Whale:${s.marketDetections.whaleActivity.detected ? "YES" : "NO"}` +
        ` Sweep:${s.marketDetections.liquiditySweep.detected ? s.marketDetections.liquiditySweep.side : "NO"}` +
        ` Abs:${s.marketDetections.cvdAbsorption.detected ? s.marketDetections.cvdAbsorption.type : "NO"}`;
      return [
        dirColored,
        s.symbol,
        statusColored,
        confColored,
        s.entry.status,
        s.entry.zone ? `${s.entry.zone.low}-${s.entry.zone.high}` : "N/A",
        s.entry.idealPrice !== null && s.entry.idealPrice !== undefined ? String(s.entry.idealPrice) : "N/A",
        `${s.scalpingDuration.minutes}min`,
        s.riskManagement.stopLoss !== null && s.riskManagement.stopLoss !== undefined ? String(s.riskManagement.stopLoss) : "N/A",
        s.riskManagement.tp1 !== null && s.riskManagement.tp1 !== undefined ? String(s.riskManagement.tp1) : "N/A",
        s.riskManagement.tp2 !== null && s.riskManagement.tp2 !== undefined ? String(s.riskManagement.tp2) : "N/A",
        s.riskManagement.tp3 !== null && s.riskManagement.tp3 !== undefined ? String(s.riskManagement.tp3) : "N/A",
        s.riskManagement.riskReward !== null && s.riskManagement.riskReward !== undefined ? String(s.riskManagement.riskReward) : "N/A",
        s.marketDetections.marketRegime,
        detections,
      ];
    }),
  }));

  for (const s of topSignals) {
    if (s.entry.reasons.length) {
      console.log(`  ${s.symbol} Reasons: ${s.entry.reasons.join("; ")}`);
    }
  }
  
  console.log(`\nSaved: ${outputFile}`);
  console.log("Status: SIGNAL ANALYSIS — NOT FINANCIAL ADVICE");
}

async function main() {
  try {
    await generateSignalIntelligence();
  } catch (error: any) {
    console.error("\nSIGNAL INTELLIGENCE ERROR:", error.message);
    process.exitCode = 1;
  }
}

main();
