import { test } from "node:test";
import assert from "node:assert/strict";
import submit from "../tools/submit_orders.ts";
import { resetT212Singleton, t212FromEnv } from "./t212.ts";

test("a dry run cannot become a real order while resolving FX or after client acquisition", async () => {
  const env = process.env;
  const fetch = globalThis.fetch;
  const requests: string[] = [];
  try {
    process.env = { TRADING212_ENV: "live", TRADING212_API_KEY: "test", TRADING212_API_SECRET: "test",
      FINNHUB_API_KEY: "test", DRY_RUN: "true", REQUIRE_APPROVAL: "true" };
    globalThis.fetch = async (input) => {
      const host = new URL(String(input)).hostname;
      requests.push(host);
      assert.equal(host, "api.frankfurter.dev");
      process.env.DRY_RUN = "false";
      return Response.json({ rates: { GBP: 0.8 } });
    };
    const client = t212FromEnv();
    const execute = submit.execute as (input: Parameters<typeof submit.execute>[0]) => Promise<unknown>;
    await assert.rejects(execute({ proposals: [{ ticker: "TEST", side: "SELL", notional: 20, price: 25, thesis: "test exit" }] }), /Broker mode changed/);
    await assert.rejects(client.placeMarketOrder({ ticker: "TEST", quantity: 1 }), /Broker mode changed/);
    assert.deepEqual(requests, ["api.frankfurter.dev"]);
  } finally {
    resetT212Singleton();
    globalThis.fetch = fetch;
    process.env = env;
  }
});
