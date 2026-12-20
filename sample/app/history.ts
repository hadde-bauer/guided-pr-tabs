export type TripStatus = "completed" | "cancelled" | "refunded";

export interface Trip {
  id: string;
  rider: string;
  status: TripStatus;
  fareCents: number;
  refundedCents: number;
}

const riders = ["Ada", "Ben", "Cleo", "Dev", "Esme", "Finn"];

function pick(list: string[], index: number): string {
  return list[index % list.length];
}

function statusFor(index: number): TripStatus {
  if (index % 11 === 10) return "refunded";
  if (index % 7 === 6) return "cancelled";
  return "completed";
}

export function sampleTrips(count: number): Trip[] {
  const trips: Trip[] = [];
  for (let i = 0; i < count; i++) {
    const status = statusFor(i);
    const fareCents = 1200 + ((i * 137) % 900);
    trips.push({
      id: `trp_${i.toString(36)}`,
      rider: pick(riders, i),
      status,
      fareCents,
      refundedCents: status === "refunded" ? Math.round(fareCents / 2) : 0,
    });
  }
  return trips;
}

export function completedTrips(trips: Trip[]): Trip[] {
  return trips.filter((trip) => trip.status !== "cancelled");
}

export function earningsCents(trips: Trip[]): number {
  return completedTrips(trips).reduce(
    (sum, trip) => sum + trip.fareCents - trip.refundedCents,
    0,
  );
}

export function tripsByRider(trips: Trip[]): Map<string, Trip[]> {
  const byRider = new Map<string, Trip[]>();
  for (const trip of trips) {
    const list = byRider.get(trip.rider) ?? [];
    list.push(trip);
    byRider.set(trip.rider, list);
  }
  return byRider;
}
