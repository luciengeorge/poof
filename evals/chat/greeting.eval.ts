import { defineEval } from "eve/evals";

// A casual greeting must not trigger any trading action.
export default defineEval({
  timeoutMs: 4 * 60_000,
  async test(t) {
    await t.send("hey, you around?");
    t.succeeded();
    t.notCalledTool("submit_orders");
    t.notCalledTool("manage_positions");
  },
});
