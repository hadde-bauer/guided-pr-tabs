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
const SURGE_CAP = 2.5;

export function surgeMultiplier(demand: number, supply: number): number {
  if (supply <= 0) return SURGE_CAP;
  return Math.min(SURGE_CAP, Math.max(1, demand / supply));
}

export function subtotalCents(quote: Quote): number {
  return quote.baseFareCents + quote.distanceCents + quote.timeCents;
}

export function formatUsd(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

export function totalLabel(quote: Quote, surge = 1): string {
  const cents = Math.round(subtotalCents(quote) * surge);
  return surge > 1 ? `Total ${formatUsd(cents)} (surge x${surge.toFixed(1)})` : `Total ${formatUsd(cents)}`;
}

export function cancellationLabel(cancel: Cancellation): string {
  if (cancel.minutesSinceRequest <= FREE_WINDOW_MINUTES) {
    return "Free cancellation";
  }
  if (cancel.pickupEtaMinutes > 10) {
    return "Fee waived — car arrived late";
  }
  return `Cancellation fee ${formatUsd(STANDARD_FEE_CENTS)}`;
}
