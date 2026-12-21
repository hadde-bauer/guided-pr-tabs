export type TripStatus = "completed" | "cancelled";

export interface Trip {
  id: string;
  rider: string;
  status: TripStatus;
  fareCents: number;
}

const riders = ["Ada", "Ben", "Cleo", "Dev", "Esme", "Finn"];

function pick(list: string[], index: number): string {
  return list[index % list.length];
}

export function sampleTrips(count: number): Trip[] {
  const trips: Trip[] = [];
  for (let i = 0; i < count; i++) {
    const status: TripStatus = i % 7 === 6 ? "cancelled" : "completed";
    trips.push({
      id: `trp_${i.toString(36)}`,
      rider: pick(riders, i),
      status,
      fareCents: 1200 + ((i * 137) % 900),
    });
  }
  return trips;
}

export function completedTrips(trips: Trip[]): Trip[] {
  return trips.filter((trip) => trip.status === "completed");
}

export function earningsCents(trips: Trip[]): number {
  return completedTrips(trips).reduce((sum, trip) => sum + trip.fareCents, 0);
}

export function cancelledShare(trips: Trip[]): number {
  if (trips.length === 0) return 0;
  const cancelled = trips.filter((trip) => trip.status === "cancelled").length;
  return cancelled / trips.length;
}
