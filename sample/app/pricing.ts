export interface Quote {
  baseFareCents: number;
  distanceCents: number;
  timeCents: number;
  surgeMultiplier?: number;
}

export interface Cancellation {
  minutesSinceRequest: number;
  pickupEtaMinutes: number;
  driverAssigned: boolean;
}

export interface FeeTier {
  /** Cancellations up to this many minutes after the request use this tier. */
  upToMinutes: number;
  feeCents: number;
}

const FREE_WINDOW_MINUTES = 3;
const TAX_RATE = 0.0825;
const LATE_CAR_GRACE_MINUTES = 8;

export const FEE_TIERS: FeeTier[] = [
  { upToMinutes: 5, feeCents: 300 },
  { upToMinutes: 15, feeCents: 550 },
  { upToMinutes: Infinity, feeCents: 800 },
];

export function subtotalCents(quote: Quote): number {
  const raw = quote.baseFareCents + quote.distanceCents + quote.timeCents;
  return Math.round(raw * (quote.surgeMultiplier ?? 1));
}

export function formatUsd(cents: number): string {
  const sign = cents < 0 ? "−" : "";
  return `${sign}$${(Math.abs(cents) / 100).toFixed(2)}`;
}

export function taxCents(quote: Quote): number {
  return Math.round(subtotalCents(quote) * TAX_RATE);
}

export function totalCents(quote: Quote): number {
  return subtotalCents(quote) + taxCents(quote);
}

export function totalLabel(quote: Quote): string {
  return `Total ${formatUsd(totalCents(quote))} incl. ${formatUsd(taxCents(quote))} tax`;
}

export function cancellationFeeCents(cancel: Cancellation): number {
  if (cancel.minutesSinceRequest <= FREE_WINDOW_MINUTES) return 0;
  if (!cancel.driverAssigned) return 0;
  if (cancel.pickupEtaMinutes > LATE_CAR_GRACE_MINUTES) return 0;
  const tier = FEE_TIERS.find((t) => cancel.minutesSinceRequest <= t.upToMinutes);
  return tier ? tier.feeCents : FEE_TIERS[FEE_TIERS.length - 1].feeCents;
}

export function cancellationLabel(cancel: Cancellation): string {
  if (cancel.minutesSinceRequest <= FREE_WINDOW_MINUTES) {
    return "Free cancellation";
  }
  if (!cancel.driverAssigned) {
    return "Free cancellation — no driver assigned yet";
  }
  if (cancel.pickupEtaMinutes > LATE_CAR_GRACE_MINUTES) {
    return "Fee waived — car arrived late";
  }
  return `Cancellation fee ${formatUsd(cancellationFeeCents(cancel))}`;
}
