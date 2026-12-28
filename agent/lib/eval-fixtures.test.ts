import { test } from "node:test";
import assert from "node:assert/strict";
import { ConvexHttpClient } from "convex/browser";
import { fixtureDatabase } from "../../scripts/eval-fixtures/database.ts";
import { marketFixture } from "../../scripts/eval-fixtures/market.ts";
import { FinnhubProvider } from "./data.ts";
import { ExaProvider } from "./exa.ts";
import { Memory, type ConvexLike } from "./memory.ts";

test("the fictional catalyst, quote, search and calendar agree through the real adapters", async () => {
  const now = Date.parse("2026-12-28T15:00:00Z");
  const fetchImpl: typeof fetch = async input => {
    const response = marketFixture(new URL(String(input)), now);
    assert.ok(response);
    return response;
  };
  const market = new FinnhubProvider({ apiKey: "fixture", fetchImpl });
  const [news] = await market.getMarketNews();
  assert.equal(news.related, "ZQFIX");
  assert.deepEqual(await market.getCompanyNews(news.related, "2026-12-27", "2026-12-28"), [news]);
  assert.deepEqual(await market.getCompanyNews("AAPL", "2026-12-27", "2026-12-28"), []);
  assert.equal((await market.getQuote(news.related)).price, 40);
  assert.equal((await market.getEarningsCalendar(news.related, "2026-12-28", "2027-03-01"))[0].date, "2027-02-11");
  const search = new ExaProvider({ apiKey: "fixture", fetchImpl });
  assert.equal((await search.search(news.related))[0].url, news.url);
  await assert.rejects(market.getQuote("UNKNOWN"), /No fixture/);
});

test("evals exercise real memory mutations without sharing previous run history", async () => {
  const old = process.env.APP_SHARED_SECRET;
  process.env.APP_SHARED_SECRET = "test-only";
  try {
    async function fresh() {
      const handle = await fixtureDatabase("test-only");
      const client = new ConvexHttpClient("http://127.0.0.1:1234", {
        fetch: async (url, init) => Response.json(await handle(new URL(String(url)).pathname, JSON.parse(String(init?.body)))),
      });
      return new Memory(client as unknown as ConvexLike, "test-only");
    }
    const memory = await fresh();
    const day = new Date().toISOString().slice(0, 10);
    assert.equal((await memory.funnelChunksForDay(day))[0].status, "done");
    assert.equal((await memory.topFunnelItems(day, 1))[0].ticker, "ZQFIX");
    assert.deepEqual(await memory.listExternalHoldings("demo"), []);
    await memory.recordOrderIntent("demo", "fixture");
    assert.equal(await memory.hasOrderIntent("demo", "fixture"), true);
    assert.equal(await (await fresh()).hasOrderIntent("demo", "fixture"), false);
  } finally {
    if (old === undefined) delete process.env.APP_SHARED_SECRET;
    else process.env.APP_SHARED_SECRET = old;
  }
});

test("the CI preload intercepts market calls and leaves unrelated requests alone", async () => {
  const env = process.env;
  const network = globalThis.fetch;
  try {
    process.env = { BROKER_FAKE: "true", TRADING212_ENV: "demo", DRY_RUN: "true",
      FINNHUB_API_KEY: "fixture", EXA_API_KEY: "fixture" };
    const forwarded: string[] = [];
    globalThis.fetch = async input => {
      forwarded.push(String(input));
      return Response.json({});
    };
    await import("../../scripts/eval-fixtures/preload.ts");
    assert.equal((await new FinnhubProvider({ apiKey: "fixture" }).getQuote("ZQFIX")).price, 40);
    assert.equal((await new ExaProvider({ apiKey: "fixture" }).search("ZQFIX")).length, 1);
    await fetch("https://example.invalid/other");
    assert.deepEqual(forwarded, ["https://example.invalid/other"]);
  } finally {
    globalThis.fetch = network;
    process.env = env;
  }
});
