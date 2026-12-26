import assert from "node:assert/strict";
import { test } from "node:test";
import { brokerContext } from "../instructions/broker.ts";

test("the model sees the current broker mode, including changes after import", () => {
  const original = process.env;
  try {
    process.env = { ...original, BROKER_FAKE: "true", TRADING212_ENV: "demo", DRY_RUN: "true" };
    assert.match(brokerContext(), /fake broker.*No orders can reach a broker/);
    process.env.DRY_RUN = "false";
    assert.match(brokerContext(), /Stop the cycle/);
    process.env.DRY_RUN = "true";
    process.env.TRADING212_ENV = "live";
    assert.match(brokerContext(), /Stop the cycle/);
    process.env.BROKER_FAKE = "false";
    assert.match(brokerContext(), /real Trading 212 account.*Orders are simulated/);
    process.env.DRY_RUN = "false";
    assert.match(brokerContext(), /Orders can be sent to a real Trading 212 account/);
    process.env.TRADING212_ENV = "demo";
    assert.match(brokerContext(), /Orders can be sent to a Trading 212 demo account/);
  } finally {
    process.env = original;
  }
});
