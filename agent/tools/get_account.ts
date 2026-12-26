import { withAmbientReadOnly } from "../lib/ambient-permissions.ts";
import { defineTool } from "eve/tools";
import { z } from "zod";
import { t212FromEnv } from "../lib/t212.ts";
import { brokerSnapshotWithFx, buildRiskSnapshot } from "../lib/execution.ts";
import { loadRiskState } from "../lib/state.ts";
import { fxForCycle } from "../lib/fx.ts";

export default withAmbientReadOnly("get_account", defineTool({
  description:
    "Read the configured broker account. Returns accountValueGbp (the authoritative total account value in GBP), cashGbp (free cash), deployedGbp (value of holdings), and per-position GBP values. All figures are GBP. Call this before proposing trades so sizing is grounded in the reported buying power.",
  inputSchema: z.object({}),
  async execute() {
    const client = t212FromEnv();
    const [account, fx] = await Promise.all([client.getBrokerSnapshot(), fxForCycle()]);
    const brokerSnapshot = brokerSnapshotWithFx(account, fx);
    const snap = buildRiskSnapshot({
      brokerSnapshot,
      ...loadRiskState(),
    });
    return {
      accountValueGbp: snap.equity,
      cashGbp: snap.cash,
      deployedGbp: snap.accountValueReconciliation.deployedValueGbp,
      snapshotTakenAt: brokerSnapshot.takenAt,
      positions: snap.positions,
      fx: { rate: fx.rate, source: fx.source, fallbackUsed: fx.source === "fallback" },
      accountValueReconciliation: snap.accountValueReconciliation,
    };
  },
}));
