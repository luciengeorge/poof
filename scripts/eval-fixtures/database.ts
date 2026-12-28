import { story } from "./market.ts";
import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import { convexTest } from "convex-test";
import { convexToJson, jsonToConvex, type JSONValue } from "convex/values";
import { makeFunctionReference } from "convex/server";

// Same extension resolution as the offline execution tests. Run the actual
// memory queries and mutations against a fresh database for each suite.
export async function fixtureDatabase(token: string) {
  const root = new URL("../../convex/", import.meta.url);
  registerHooks({ resolve(specifier, context, next) {
    if (specifier.startsWith(".") && context.parentURL?.startsWith(root.href)) {
      const base = new URL(specifier, context.parentURL);
      for (const ext of [".ts", ".js"]) if (existsSync(new URL(base.href + ext))) return next(base.href + ext, context);
    }
    return next(specifier, context);
  } });
  const schema = (await import(new URL("schema.ts", root).href)).default;
  const db = convexTest(schema, {
    "./_generated/server.js": () => import(new URL("_generated/server.js", root).href),
    "./memory.ts": () => import(new URL("memory.ts", root).href),
    "./operationalEvidence.ts": () => import(new URL("operationalEvidence.ts", root).href),
  });
  const now = Date.now();
  const day = new Date(now).toISOString().slice(0, 10);
  const chunk = await db.mutation(makeFunctionReference<"mutation">("memory:claimFunnelChunk"),
    { token, day, chunks: 1, now });
  await db.mutation(makeFunctionReference<"mutation">("memory:finishFunnelChunk"),
    { token, id: chunk.id, status: "done", finishedAt: now, tickers: 1, items: 1 });
  const { related, ...article } = story;
  await db.mutation(makeFunctionReference<"mutation">("memory:upsertFunnelItems"), {
    token, items: [{ ...article, ticker: related, day, publishedAt: now - 30 * 60_000, screenedAt: now,
      model: "fixture", freshCatalyst: 0.9, pricedIn: 0.3, strategyTag: "news-catalyst",
      strategyTagConfidence: 0.8, higherIn10d: 0.6, score: 0.63 }],
  });
  return async (route: string, payload: { path: string; args: JSONValue[] }) => {
    const { path, args } = payload;
    if (!/^(memory|operationalEvidence):\w+$/.test(path)) throw new Error("Unknown fixture function");
    const input = jsonToConvex(args[0]) as Record<string, unknown>;
    if (route !== "/api/query" && route !== "/api/mutation") throw new Error("Unknown fixture route");
    const value = route === "/api/query"
      ? await db.query(makeFunctionReference<"query">(path), input)
      : await db.mutation(makeFunctionReference<"mutation">(path), input);
    return { status: "success", value: convexToJson(value ?? null) };
  };
}
