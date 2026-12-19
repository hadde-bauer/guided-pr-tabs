export interface Quote {
  baseFareCents: number;
  distanceCents: number;
  timeCents: number;
}

export interface Cancellation {
  minutesSinceRequest: number;
  pickupEtaMinutes: number;
}

const FREE_WINDOW_MINUTES = 2;
const STANDARD_FEE_CENTS = 550;

export function subtotalCents(quote: Quote): number {
  return quote.baseFareCents + quote.distanceCents + quote.timeCents;
}

export function formatUsd(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

export function totalLabel(quote: Quote): string {
  return `Total ${formatUsd(subtotalCents(quote))}`;
}

export function cancellationLabel(cancel: Cancellation): string {
  if (cancel.minutesSinceRequest <= FREE_WINDOW_MINUTES) {
    return "Free cancellation — no charge";
  }
  if (cancel.pickupEtaMinutes > 10) {
    return "Fee waived — car arrived late";
  }
  return `Cancellation fee ${formatUsd(STANDARD_FEE_CENTS)}`;
}
