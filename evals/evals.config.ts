import { defineEvalConfig } from "eve/evals";

// Keep turns serial: CI uses a fictional market and a real model.
// Eve waits ten minutes for the first or next model chunk (MODEL_OUTPUT_TIMEOUT_MS).
// Leave five more minutes for work before the stall, a model retry and the rest of
// the cycle. Chat cases keep their own four-minute limit.
export default defineEvalConfig({
  maxConcurrency: 1,
  timeoutMs: 15 * 60_000,
});
