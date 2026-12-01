
const EXCLUDED_BASE_ASSETS = new Set([
  // Stablecoins
  "USDC", "FDUSD", "TUSD", "USDP",
  "BUSD", "DAI", "USD1", "RLUSD",
  "U", "RWUSD", "USDE", "USDS",
  "PYUSD", "USDD", "USTC", "FRAX",
  "BFUSD", "XUSD",

  // Fiat currencies
  "EUR", "TRY",

  // Tokenized gold
  "XAUT",

  // Major assets excluded from discovery
  "BTC", "ETH"
]);

const EXCLUDED_SYMBOLS = new Set([
  // Known tokenized equities
  "SOXLBUSDT",
  "MSTRBUSDT",
  "CRCLBUSDT",
  "NVDABUSDT",
  "SNDKBUSDT",
  "GOOGLBUSDT",
  "ASMLBUSDT",
  "DELLBUSDT",
  "JPMBUSDT",
  "LLYBUSDT",
  "AMDBUSDT",
  "VSTBUSDT",
  "GEVBUSDT",
  "CRWDBUSDT",
  "ADBEBUSDT"
]);

const LEVERAGED_SUFFIXES = [
  "UP",
  "DOWN",
  "BULL",
  "BEAR"
];

export function isEligibleSpotUsdt(symbolInfo: {
  symbol: string;
  status: string;
  quoteAsset: string;
  baseAsset: string;
  isSpotTradingAllowed: boolean;
}): boolean {
  if (symbolInfo.status !== "TRADING") return false;
  if (symbolInfo.quoteAsset !== "USDT") return false;
  if (!symbolInfo.isSpotTradingAllowed) return false;

  if (EXCLUDED_BASE_ASSETS.has(symbolInfo.baseAsset)) {
    return false;
  }

  if (EXCLUDED_SYMBOLS.has(symbolInfo.symbol)) {
    return false;
  }

  if (
    LEVERAGED_SUFFIXES.some(suffix =>
      symbolInfo.baseAsset.endsWith(suffix)
    )
  ) {
    return false;
  }

  return true;
}

export function isEligibleFuturesUsdt(symbolInfo: {
  symbol: string;
  status: string;
  quoteAsset: string;
  baseAsset: string;
  contractType: string;
  marginAsset: string;
}): boolean {
  if (symbolInfo.status !== "TRADING") return false;
  if (symbolInfo.quoteAsset !== "USDT") return false;
  if (symbolInfo.contractType !== "PERPETUAL") return false;
  if (symbolInfo.marginAsset !== "USDT") return false;

  if (EXCLUDED_BASE_ASSETS.has(symbolInfo.baseAsset)) {
    return false;
  }

  if (EXCLUDED_SYMBOLS.has(symbolInfo.symbol)) {
    return false;
  }

  if (
    LEVERAGED_SUFFIXES.some(suffix =>
      symbolInfo.baseAsset.endsWith(suffix)
    )
  ) {
    return false;
  }

  return true;
}
