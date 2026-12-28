import { isDryRun } from "../../agent/lib/state.ts";
// Loaded only by the isolated CI runner, never by the deployed agent.
import { marketFixture } from "./market.ts";

if (process.env.BROKER_FAKE !== "true" || !isDryRun() ||
    process.env.TRADING212_ENV !== "demo" || process.env.FINNHUB_API_KEY !== "fixture" ||
    process.env.EXA_API_KEY !== "fixture") throw new Error("Unsafe eval fixture environment");

const network = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  const response = marketFixture(url, Date.now());
  if (response && url.pathname === "/api/v1/quote" && url.searchParams.get("symbol") === "ZQFIX") {
    console.info("[eval-fixture] fictional quote served");
  }
  return response ?? network(input, init);
};
