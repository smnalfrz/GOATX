import axios from "axios";
import { BINANCE_API, FUTURES_API_VERSION } from "../binance-client";
import { moduleHeader } from "../ui/theme";

async function main() {
  console.log("\n" + moduleHeader("GOATX BINANCE CONNECTION", "BINANCE USDⓈ-M FUTURES · CONNECTION CHECK"));
  try {
    const response = await axios.get(
      `${BINANCE_API}${FUTURES_API_VERSION}/exchangeInfo`,
      { timeout: 15000 }
    );

    const symbols = response.data.symbols.filter(
      (s: any) =>
        s.status === "TRADING" &&
    s.quoteAsset === "USDT" &&
    s.isFuturesTradingAllowed
    );

    console.log("Connection: ONLINE");
    console.log("Futures USDT pairs:", symbols.length);
    console.log("Sample pairs:");

    symbols.slice(0, 15).forEach((s: any) => {
      console.log("-", s.symbol);
    });

  } catch (error: any) {
    console.log("Connection: FAILED");
    console.log(error.message);
  }
}

main();
