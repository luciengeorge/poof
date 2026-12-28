import { isDryRun } from "../../agent/lib/state.ts";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { fixtureDatabase } from "./database.ts";

if (process.env.GITHUB_ACTIONS !== "true" || !isDryRun() ||
    process.env.BROKER_FAKE !== "true" || process.env.TRADING212_ENV !== "demo") {
  throw new Error("Isolated evals require the CI demo broker and dry run");
}
const token = randomUUID();
console.log(`::add-mask::${token}`);
process.env.APP_SHARED_SECRET = token;
const handle = await fixtureDatabase(token);
let failed = false;
const server = createServer(async (req, res) => {
  try {
    let body = "";
    for await (const chunk of req) body += chunk;
    res.end(JSON.stringify(await handle(req.url ?? "", JSON.parse(body))));
  } catch {
    // Never print the request, memory contents, or provider errors in public CI.
    console.error("Fixture database request failed on", req.url === "/api/query" ? "query" : "mutation");
    failed = true;
    res.writeHead(500).end("Eval fixture database request failed");
  }
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
try {
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing fixture server address");
  const child = spawn("pnpm", ["eval", "--strict", "--junit", ".eve/junit.xml"], {
    stdio: "inherit",
    env: { ...process.env, POOF_EVAL_SCENARIO: "fictional", CONVEX_URL: `http://127.0.0.1:${address.port}`, CONVEX_APP_SECRET: token,
      FINNHUB_API_KEY: "fixture", EXA_API_KEY: "fixture", USD_GBP_RATE: "0.75",
      NODE_OPTIONS: `--import=${new URL("./preload.ts", import.meta.url).href}` },
  });
  const [code] = await once(child, "exit");
  process.exitCode = failed ? 1 : code ?? 1;
} finally {
  server.close();
}
