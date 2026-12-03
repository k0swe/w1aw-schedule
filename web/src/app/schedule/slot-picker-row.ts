import { signal } from '@angular/core';
import type { ReservationBatchResult, Shift } from 'w1aw-schedule-shared';
import { shiftId } from 'w1aw-schedule-shared';

import type {
  AdminSelection,
  PickerChange,
  PickerSelection,
} from './slot-picker-model';

export type PickerStatus = {
  kind: 'draft' | 'pending' | 'saved' | 'error';
  text: string;
};

/** Row-local state; neither picker cell owns or mutates the other's inputs. */
export class SlotPickerRow {
  readonly pending = signal(false);
  readonly adminStatus = signal<PickerStatus | undefined>(undefined);
  readonly adminDraft = signal<AdminSelection>({});
  readonly status = signal<PickerStatus | undefined>(undefined);
  readonly draft = signal<PickerSelection | undefined>(undefined);
  private readonly acknowledged = signal(
    new Map<string, { before: string | null; next: Shift }>(),
  );

  shifts(live: Shift[]): Shift[] {
    const acknowledged = this.acknowledged();
    // Overlay an acknowledged write only until the live snapshot advances beyond
    // its original version. A distinct live version always wins over the overlay.
    return live.map((shift) => {
      const saved = acknowledged.get(shiftId(shift));
      return saved && (shift.reservationVersion ?? null) === saved.before
        ? saved.next
        : shift;
    });
  }

  acknowledge(
    previous: Shift[],
    changes: PickerChange[],
    result: ReservationBatchResult,
    operator: (change: PickerChange) => { uid: string; callsign?: string },
  ): void {
    this.acknowledged.update((current) => {
      const next = new Map(current);
      for (const change of changes) {
        const shift = previous.find((item) => shiftId(item) === change.shiftId);
        const version = result.versions[change.shiftId];
        if (!shift || !version) continue;
        const reserve =
          change.action === 'assign' || change.action === 'reserve';
        const { uid, callsign } = operator(change);
        // If a second mutation used an already acknowledged version before the
        // listener caught up, also recognize the original listener version.
        const prior = next.get(change.shiftId);
        next.set(change.shiftId, {
          before:
            prior?.next.reservationVersion === change.expectedVersion
              ? prior.before
              : change.expectedVersion,
          next: {
            ...shift,
            reservationVersion: version,
            reservedBy: reserve ? uid : null,
            reservedDetails: reserve ? (callsign ? { callsign } : {}) : null,
          },
        });
      }
      return next;
    });
  }
}
