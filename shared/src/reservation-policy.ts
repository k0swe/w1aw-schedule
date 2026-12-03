export const BAND_MODE_PAIR = 'band-mode-pair';
export const UNIQUE_BAND_AND_MODE = 'unique-band-and-mode';
export type ReservationPolicy =
  | typeof BAND_MODE_PAIR
  | typeof UNIQUE_BAND_AND_MODE;

export interface ReservationRequest {
  eventId: string;
  shiftId: string;
  action: 'reserve' | 'cancel' | 'assign' | 'clear';
  targetUid?: string;
  expectedVersion: string | null;
}

export interface ReservationBatchRequest {
  eventId: string;
  changes: Omit<ReservationRequest, 'eventId'>[];
}

export interface ReservationBatchResult {
  versions: Record<string, string | null>;
}

export interface OccupiedShift {
  band: string;
  mode: string;
  reservedBy: string;
  callsign?: string;
}

export interface ReservationConflict {
  kind: 'single-shift' | 'band' | 'mode';
  booking: OccupiedShift;
}

/** Evaluate a new, empty cell against occupied cells in the same event and slot. */
export function reservationConflict(
  shift: { band: string; mode: string },
  uid: string,
  multiShift: boolean,
  occupied: readonly OccupiedShift[],
): ReservationConflict | undefined {
  const own = occupied.find((booking) => booking.reservedBy === uid);
  if (own && !multiShift) return { kind: 'single-shift', booking: own };
  const band = occupied.find((booking) => booking.reservedBy !== uid && booking.band === shift.band);
  if (band) return { kind: 'band', booking: band };
  const mode = occupied.find((booking) => booking.reservedBy !== uid && booking.mode === shift.mode);
  return mode && { kind: 'mode', booking: mode };
}

export function formatReservationConflict({ kind, booking }: ReservationConflict): string {
  if (kind === 'single-shift') return `You have ${booking.band} m ${booking.mode} reserved.`;
  const operator = booking.callsign || 'Another operator';
  return `${operator} has ${kind === 'band' ? `${booking.band} m` : booking.mode} reserved.`;
}
