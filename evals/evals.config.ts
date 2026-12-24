import { defineEvalConfig } from "eve/evals";

// Keep turns serial: the broker is fake in CI, but market data and model calls are live.
// A full cycle can still be waiting on the model after four minutes with every tool
// settled. Allow ten minutes for the whole turn, including subagents, without retrying
// a partially executed cycle. Short chat cases keep their own four-minute limit.
export default defineEvalConfig({
  maxConcurrency: 1,
  timeoutMs: 10 * 60_000,
});
