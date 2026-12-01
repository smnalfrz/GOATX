import axios from "axios";
import { Agent } from "node:https";

// GOATX shared Binance public market-data client.
// USDⓈ-M Futures (fapi.v1) — IPv4 avoids the broken IPv6 route on the current mobile network.
axios.defaults.httpsAgent = new Agent({
  family: 4,
  keepAlive: true
});

export const BINANCE_API = "https://fapi.binance.com";
export const FUTURES_API_VERSION = "/fapi/v1";
export const MARKET_TYPE = "USD_S_M_FUTURES";
