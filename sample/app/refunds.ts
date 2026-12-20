import { Cancellation, cancellationFeeCents, formatUsd } from "./pricing";
import { Trip } from "./history";

export type RefundReason = "cancelled_free" | "cancelled_fee" | "late_car" | "service_issue";

export interface Refund {
  tripId: string;
  amountCents: number;
  reason: RefundReason;
  note: string;
}

/** Riders get back what they paid minus any cancellation fee. */
export function refundForCancellation(trip: Trip, cancel: Cancellation): Refund {
  const fee = cancellationFeeCents(cancel);
  const amount = Math.max(0, trip.fareCents - fee);
  let reason: RefundReason = fee === 0 ? "cancelled_free" : "cancelled_fee";
  if (fee === 0 && cancel.pickupEtaMinutes > 8) reason = "late_car";
  return {
    tripId: trip.id,
    amountCents: amount,
    reason,
    note: fee === 0 ? "Full refund" : `Refund after ${formatUsd(fee)} fee`,
  };
}

/** Support can refund part of a completed trip, capped at the fare. */
export function serviceRefund(trip: Trip, requestedCents: number): Refund {
  const amount = Math.min(trip.fareCents, Math.max(0, Math.round(requestedCents)));
  return {
    tripId: trip.id,
    amountCents: amount,
    reason: "service_issue",
    note: amount === trip.fareCents ? "Full refund (service issue)" : "Partial refund (service issue)",
  };
}

export function totalRefundedCents(refunds: Refund[]): number {
  return refunds.reduce((sum, refund) => sum + refund.amountCents, 0);
}

export function refundSummary(refunds: Refund[]): string {
  if (!refunds.length) return "No refunds";
  const count = refunds.length === 1 ? "1 refund" : `${refunds.length} refunds`;
  return `${count} · ${formatUsd(totalRefundedCents(refunds))}`;
}
