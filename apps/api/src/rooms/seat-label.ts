import type { SeatIndex } from '@prl/poker-engine';

/** What a seat is called when it has no name to show, as the table's plates count: from one. */
export function seatLabel(seat: SeatIndex): string {
  return `Seat ${String(seat + 1)}`;
}
