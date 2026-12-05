"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const axios_1 = __importDefault(require("axios"));
const binance_client_1 = require("../binance-client");
const theme_1 = require("../ui/theme");
async function main() {
    console.log("\n" + (0, theme_1.moduleHeader)("GOATX BINANCE CONNECTION", "BINANCE USDⓈ-M FUTURES · CONNECTION CHECK"));
    try {
        const response = await axios_1.default.get(`${binance_client_1.BINANCE_API}${binance_client_1.FUTURES_API_VERSION}/exchangeInfo`, { timeout: 15000 });
        const symbols = response.data.symbols.filter((s) => s.status === "TRADING" &&
            s.quoteAsset === "USDT" &&
            s.isFuturesTradingAllowed);
        console.log("Connection: ONLINE");
        console.log("Futures USDT pairs:", symbols.length);
        console.log("Sample pairs:");
        symbols.slice(0, 15).forEach((s) => {
            console.log("-", s.symbol);
        });
    }
    catch (error) {
        console.log("Connection: FAILED");
        console.log(error.message);
    }
}
main();
//# sourceMappingURL=test.js.map