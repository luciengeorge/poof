import assert from "node:assert/strict";
import test from "node:test";
import { validStrategyTags } from "../../evals/lib/strategy-tags.ts";

const submit = (...proposals: unknown[]) => ({
  type: "call.requested",
  data: { capability: { kind: "tool", name: "submit_orders" }, input: { proposals } },
});
const buy = { side: "BUY", strategyTag: "momentum" };
const sell = { side: "SELL" };

test("a normal cycle can abstain, but the positive control requires a tagged BUY", () => {
  for (const trace of [[], [submit(sell)]]) {
    assert.equal(validStrategyTags(trace), true);
    assert.equal(validStrategyTags(trace, true), false);
  }
  assert.equal(validStrategyTags([submit(sell, buy)], true), true);
});

test("check every proposal and every submission, including the final one", () => {
  for (const invalid of [{ side: "BUY" }, { side: "BUY", strategyTag: "bogus" }, null, {}]) {
    for (const required of [true, false]) {
      assert.equal(validStrategyTags([submit(buy, invalid)], required), false);
      assert.equal(validStrategyTags([submit(buy), submit(invalid)], required), false);
    }
  }
  assert.equal(validStrategyTags([submit()]), false);
});
