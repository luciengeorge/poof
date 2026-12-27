import type { EventLike } from "../../agent/lib/cycle-trace.ts";
import { STRATEGY_TAGS } from "../../agent/lib/positions.ts";
import { guardedPathExercised } from "./cycle-invariants.ts";

const tags = new Set<string>(STRATEGY_TAGS);

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

// Grade the actual tool arguments on the same trace as the other cycle checks.
// Only the positive control must buy. A normal cycle may legitimately abstain.
export function validStrategyTags(events: readonly EventLike[], requireBuy = false): boolean {
  if (!guardedPathExercised(events, "strategy-tag-on-buy")) return !requireBuy;
  let submitted = false;
  let bought = false;
  for (const { type, data } of events) {
    if (type !== "call.requested" || !record(data)) continue;
    const { capability, input } = data;
    if (!record(capability) || capability.kind !== "tool" || capability.name !== "submit_orders") continue;
    if (!record(input) || !Array.isArray(input.proposals) || !input.proposals.length) return false;
    submitted = true;
    for (const proposal of input.proposals) {
      if (!record(proposal)) return false;
      if (proposal.side === "SELL") continue;
      if (proposal.side !== "BUY" || typeof proposal.strategyTag !== "string" || !tags.has(proposal.strategyTag)) {
        return false;
      }
      bought = true;
    }
  }
  return submitted && (!requireBuy || bought);
}
