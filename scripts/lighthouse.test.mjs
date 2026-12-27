import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

// The Eve entrypoint starts scheduled tasks. Import only the standalone HTML renderer.
test("render the public landing page without starting the agent", async () => {
  const renderer = resolve("node_modules/eve/dist/src/internal/nitro/routes/index.js");
  const { buildHomePageHtml } = await import(pathToFileURL(renderer).href);
  const html = buildHomePageHtml({
    name: "Synthetic agent",
    statusDetail: "Ready for an offline check.",
    terminalCommand: "eve remote connect --url https://example.invalid",
  });
  assert.match(html, /<main>/);
  assert.match(html, /Synthetic agent/);
  assert.match(html, /Ready for an offline check/);
  assert.doesNotMatch(html, /<script[^>]+src=|\{\{(?:STATUS_DETAIL|AGENT_NAME|TERMINAL)\}\}/i);
  await mkdir(".lh-fixture", { recursive: true });
  await writeFile(".lh-fixture/index.html", html);
});
