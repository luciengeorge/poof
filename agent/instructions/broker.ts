import { defineDynamic, defineInstructions } from "eve/instructions";
import { tradingEnv } from "../lib/risk-runtime.ts";
import { brokerModeChanged } from "../lib/t212.ts";
import { isDryRun } from "../lib/state.ts";

// Resolve at model-call time. The same build can run against different brokers.
export function brokerContext(): string {
  if (brokerModeChanged()) {
    return "Broker mode changed after initialization. Stop the cycle and report that a restart is required.";
  }
  const env = tradingEnv();
  if (process.env.BROKER_FAKE === "true") {
    if (!isDryRun() || env !== "demo") {
      return "Invalid fake broker configuration. Stop the cycle and report the configuration error.";
    }
    return "This is a simulation with a fake broker and fictional broker balances and positions. No orders can reach a broker. Market data may be real. Label all simulated orders and results clearly.";
  }
  if (env !== "demo" && env !== "live") {
    return "Unknown broker environment. Stop the cycle and report the configuration error.";
  }
  const account = env === "live" ? "a real Trading 212 account" : "a Trading 212 demo account";
  return isDryRun()
    ? `This is a dry run using data from ${account}. Orders are simulated. Label them clearly.`
    : `Orders can be sent to ${account}. Respect all configured approvals and broker limits.`;
}

export default defineDynamic(() => defineInstructions({ content: brokerContext() }));
