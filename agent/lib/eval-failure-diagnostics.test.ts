import assert from "node:assert/strict";
import { test } from "node:test";
import { cycleEvalMessage, failureDiagnostics, diagnoseTurn } from "../../evals/lib/failure-diagnostics.ts";

test("failure diagnostics distinguish unfinished tools, children and model runs without payloads", () => {
  const secret = "private-payload-must-not-appear";
  const events = [
    { type: "call.requested", data: { callId: "done", capability: { kind: "tool", name: secret }, input: secret } },
    { type: "call.settled", data: { callId: "done", output: secret } },
    { type: "call.requested", data: { callId: secret, capability: { kind: "agent", name: "red_team" } } },
    { type: "call.requested", data: { callId: "tool", capability: { kind: "tool" } } },
    { type: "call.requested", data: { callId: "other", capability: { kind: secret } } },
    { type: "child.opened", data: { sessionId: secret } },
    { type: "model.requested", data: { runId: "finished" } },
    { type: "model.started", data: { runId: "finished" } },
    { type: "model.settled", data: { runId: "finished", error: secret } },
    { type: "model.requested", data: { runId: secret } },
    { type: "model.started", data: { runId: secret } },
    { type: "model.retried", data: { runId: secret, error: secret } },
    { type: secret, data: {} },
  ];
  assert.deepEqual(failureDiagnostics(events), { lastCapability: "other", reviewerFailed: false, callsRequested: 4, callsSettled: 1,
    modelsRequested: 2, modelsStarted: 2, modelsRetried: 1, modelsSettled: 1, childrenOpened: 1,
    pendingTools: 1, pendingAgents: 1, pendingOtherCalls: 1, pendingModels: 1,
    pendingCapabilities: { red_team: 1, other: 2 } });
  assert.ok(!JSON.stringify(failureDiagnostics(events)).includes(secret));
});

test("memory-step stalls retain their capability labels until settled", () => {
  for (const name of ["memory_gate", "amend_memory"]) {
    const events = [{ type: "call.requested", data: { callId: "private-id", capability: { kind: name === "memory_gate" ? "agent" : "tool", name } } }];
    assert.deepEqual(failureDiagnostics(events).pendingCapabilities, { [name]: 1 });
    assert.deepEqual(failureDiagnostics([...events, { type: "call.settled", data: { callId: "private-id" } }]).pendingCapabilities, {});
  }
});

test("forced timeout reads the live buffer even when the session snapshot is empty", async () => {
  const lines: string[] = [];
  const old = console.error;
  console.error = (...args) => { lines.push(args.join(" ")); };
  try {
    const error = new Error("secret-error-must-not-be-logged");
    const session = { events: [] };
    const live = {
      events: [{ type: "model.requested", data: { runId: "secret-run-id" } }],
      result: () => new Promise<never>((_, reject) => setTimeout(() => reject(error), 5)),
    };
    await assert.rejects(diagnoseTurn(live), e => e === error);
    assert.equal(session.events.length, 0);
    assert.equal(lines.length, 1);
    assert.ok(!lines[0].includes("secret"));
    assert.equal(JSON.parse(lines[0].slice(lines[0].indexOf("{"))).pendingModels, 1);
    assert.equal(await diagnoseTurn({ events: [], result: async () => "ok" }), "ok");
    assert.equal(lines.length, 1);
  } finally { console.error = old; }
});

test("resolved failures distinguish a failed reviewer from a failure before delegation", async () => {
  const lines: string[] = [];
  const old = console.error;
  console.error = (...args) => { lines.push(args.join(" ")); };
  try {
    for (const name of ["rubric_check", "red_team"]) {
      const events = [
        { type: "call.requested", data: { callId: "private", capability: { name } } },
        { type: "call.settled", data: { callId: "private", outcome: name === "red_team" ? "failed" : "completed" } },
      ];
      const failed = { status: "failed", error: "private" };
      assert.equal(await diagnoseTurn({ events, result: async () => failed }), failed);
      const line = lines.pop()!;
      assert.ok(!line.includes("private"));
      const counts = JSON.parse(line.slice(line.indexOf("{")));
      assert.equal(counts.lastCapability, name);
      assert.equal(counts.reviewerFailed, name === "red_team");
    }
  } finally { console.error = old; }
});

test("fake cycle prompts use the broker's default demo scope only in dry run", () => {
  const original = process.env;
  const message = "Run one trading cycle.";
  try {
    process.env = { BROKER_FAKE: "true", DRY_RUN: "true" };
    const implicit = cycleEvalMessage(message);
    assert.match(implicit, /simulated orders only/);
    assert.ok(implicit.endsWith(message));
    process.env.TRADING212_ENV = "demo";
    assert.equal(cycleEvalMessage(message), implicit);
    process.env.TRADING212_ENV = "live";
    assert.equal(cycleEvalMessage(message), message);
    process.env.TRADING212_ENV = "demo";
    process.env.DRY_RUN = "false";
    assert.equal(cycleEvalMessage(message), message);
    process.env.DRY_RUN = "true";
    process.env.BROKER_FAKE = "false";
    assert.equal(cycleEvalMessage(message), message);
  } finally { process.env = original; }
});
