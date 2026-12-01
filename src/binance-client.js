"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.MARKET_TYPE = exports.FUTURES_API_VERSION = exports.BINANCE_API = void 0;
const axios_1 = __importDefault(require("axios"));
const node_https_1 = require("node:https");
// GOATX shared Binance public market-data client.
// USDⓈ-M Futures (fapi.v1) — IPv4 avoids the broken IPv6 route on the current mobile network.
axios_1.default.defaults.httpsAgent = new node_https_1.Agent({
    family: 4,
    keepAlive: true
});
exports.BINANCE_API = "https://fapi.binance.com";
exports.FUTURES_API_VERSION = "/fapi/v1";
exports.MARKET_TYPE = "USD_S_M_FUTURES";
