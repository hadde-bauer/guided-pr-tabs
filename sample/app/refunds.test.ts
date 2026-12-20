import { strict as assert } from "node:assert";
import { test } from "node:test";
import { refundForCancellation, serviceRefund, refundSummary } from "./refunds";
import { Trip } from "./history";

const trip: Trip = { id: "trp_1", rider: "Ada", status: "cancelled", fareCents: 1500, refundedCents: 0 };

test("free window refunds everything", () => {
  const refund = refundForCancellation(trip, { minutesSinceRequest: 2, pickupEtaMinutes: 4, driverAssigned: true });
  assert.equal(refund.amountCents, 1500);
  assert.equal(refund.reason, "cancelled_free");
});

test("tiered fee is kept back", () => {
  const refund = refundForCancellation(trip, { minutesSinceRequest: 10, pickupEtaMinutes: 4, driverAssigned: true });
  assert.equal(refund.amountCents, 950);
  assert.equal(refund.reason, "cancelled_fee");
});

test("late car waives the fee", () => {
  const refund = refundForCancellation(trip, { minutesSinceRequest: 10, pickupEtaMinutes: 12, driverAssigned: true });
  assert.equal(refund.reason, "late_car");
});

test("service refunds are capped at the fare", () => {
  assert.equal(serviceRefund(trip, 99999).amountCents, 1500);
  assert.equal(serviceRefund(trip, -5).amountCents, 0);
});

test("summary counts and totals refunds", () => {
  assert.equal(refundSummary([]), "No refunds");
  assert.equal(refundSummary([serviceRefund(trip, 500), serviceRefund(trip, 250)]), "2 refunds · $7.50");
});
