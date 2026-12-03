import { DatePipe } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
} from '@angular/core';
import { MatButton } from '@angular/material/button';
import { MatCheckbox } from '@angular/material/checkbox';
import { MatTooltip } from '@angular/material/tooltip';
import { firstValueFrom } from 'rxjs';
import { MODES, TWO_HOURS_IN_MS, shiftId } from 'w1aw-schedule-shared';

import type { ScheduleComponent } from './schedule.component';
import { ScheduleService } from './schedule.service';
import {
  PickerAxis,
  PickerChange,
  pickerChoiceUnavailableReason,
  pickerSelection,
  planPickerToggle,
} from './slot-picker-model';
import { SlotPickerRow } from './slot-picker-row';

export const choiceLabel = (axis: PickerAxis, value: string) =>
  axis === 'band'
    ? `${value} m`
    : ({ phone: 'Phone', cw: 'CW', digital: 'Digital' }[value] ?? value);
export const pairLabel = ({ band, mode }: { band: string; mode: string }) =>
  `${choiceLabel('band', band)} ${choiceLabel('mode', mode)}`;

@Component({
  selector: 'kel-slot-picker-cell',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DatePipe, MatButton, MatCheckbox, MatTooltip],
  templateUrl: './slot-picker-cell.component.html',
  styleUrl: './slot-picker-cell.component.scss',
})
export class SlotPickerCellComponent {
  readonly axis = input.required<PickerAxis>();
  readonly time = input.required<Date>();
  readonly row = input.required<SlotPickerRow>();
  readonly bands = input.required<readonly string[]>();
  readonly context = input.required<ScheduleComponent['gridContext']>();
  private readonly schedule = inject(ScheduleService);
  readonly uid = computed(() => this.context().cellUser()?.uid);
  readonly shifts = computed(() => {
    const live = this.context().slotShifts(this.time());
    return live && this.row().shifts(live);
  });
  readonly selfContext = computed(() => {
    const context = this.context();
    const ended =
      this.time().getTime() + TWO_HOURS_IN_MS <= context.currentTimeMs;
    return {
      uid: this.uid(),
      shifts: this.shifts(),
      visibleBands: this.bands(),
      draft: this.row().draft(),
      multiShift: context.cellEventApproval()?.multiShift === true,
      cancelUnavailableReason: ended ? 'This shift has ended.' : undefined,
      reserveUnavailableReason: ended
        ? 'This shift has ended.'
        : !context.cellUserSettings()?.callsign
          ? 'Set your callsign to reserve a shift.'
          : context.cellEventApproval()?.status !== 'Approved'
            ? 'You need approval for this event.'
            : undefined,
    };
  });
  readonly selection = computed(() => pickerSelection(this.selfContext()));
  readonly choices = computed(() =>
    (this.axis() === 'band' ? this.bands() : MODES).map((value) => {
      const axis = this.axis();
      return {
        value,
        label: choiceLabel(axis, value),
        checked:
          this.selection()[axis === 'band' ? 'bands' : 'modes'].includes(value),
        reason: pickerChoiceUnavailableReason(this.selfContext(), {
          axis,
          value,
        }),
      };
    }),
  );
  readonly own = computed(
    () => this.shifts()?.filter((s) => s.reservedBy === this.uid()) ?? [],
  );
  readonly savedPairs = computed(() => this.own().map(pairLabel).join(', '));

  constructor() {
    effect(() => {
      if (this.axis() !== 'band') return;
      const row = this.row();
      const draft = row.draft();
      const filtered = this.selection();
      if (draft && draft.bands.length !== filtered.bands.length) {
        row.draft.set(
          filtered.bands.length || filtered.modes.length ? filtered : undefined,
        );
        if (!row.pending())
          row.status.set({
            kind: 'draft',
            text: 'Not saved — hidden band selection cleared.',
          });
      }
    });
  }

  reasonId(index: number): string {
    return `picker-reason-${this.time().getTime()}-${this.axis()}-${index}`;
  }

  onRadioKey(event: KeyboardEvent): void {
    const offset = ['ArrowUp', 'ArrowLeft'].includes(event.key)
      ? -1
      : ['ArrowDown', 'ArrowRight'].includes(event.key)
        ? 1
        : 0;
    if (!offset) return;
    const target = event.target as HTMLElement;
    const radios = Array.from(
      target
        .closest('[role="radiogroup"]')
        ?.querySelectorAll<HTMLButtonElement>(
          '[role="radio"]:not([aria-disabled="true"])',
        ) ?? [],
    );
    if (!radios.length) return;
    event.preventDefault();
    const current = radios.indexOf(target as HTMLButtonElement);
    const next = radios[(current + offset + radios.length) % radios.length];
    next.focus();
    if (next.getAttribute('aria-checked') !== 'true') next.click();
  }

  async toggle(value: string): Promise<void> {
    const row = this.row();
    const self = this.selfContext();
    if (row.pending() || !self.uid) return;
    const plan = planPickerToggle(self, { axis: this.axis(), value });
    const { changes, nextSelection, reason } = plan;
    if (!changes.length) {
      row.draft.set(nextSelection);
      if (reason)
        row.status.set({ kind: 'draft', text: `Not saved — ${reason}` });
      else if (!!nextSelection.bands.length !== !!nextSelection.modes.length)
        row.status.set({
          kind: 'draft',
          text: `Not saved — choose a ${nextSelection.bands.length ? 'mode' : 'band'}.`,
        });
      else row.status.set(undefined);
      return;
    }
    const reserves = changes.some((c) => c.action === 'reserve');
    const cancels = changes.some((c) => c.action === 'cancel');
    row.pending.set(true);
    row.status.set({
      kind: 'pending',
      text:
        reserves && cancels ? 'Moving…' : reserves ? 'Saving…' : 'Canceling…',
    });
    try {
      await this.edit(row, changes);
      row.draft.set(nextSelection);
      row.status.set(
        reason
          ? { kind: 'draft', text: reason }
          : !reserves &&
              !!nextSelection.bands.length !== !!nextSelection.modes.length
            ? {
                kind: 'draft',
                text: `Canceled. Not saved — choose a ${nextSelection.bands.length ? 'mode' : 'band'}.`,
              }
            : { kind: 'saved', text: reserves ? 'Saved.' : 'Canceled.' },
      );
    } catch (error) {
      row.draft.set(undefined);
      row.status.set({
        kind: 'error',
        text: `Not saved — ${this.errorMessage(error)}`,
      });
    } finally {
      row.pending.set(false);
    }
  }

  private async edit(
    row: SlotPickerRow,
    changes: PickerChange[],
    target?: { uid: string; callsign: string },
  ): Promise<void> {
    const shifts = this.shifts() ?? [];
    const context = this.context();
    const operator = target ?? {
      uid: this.uid() ?? '',
      callsign: context.cellUserSettings()?.callsign,
    };
    const result = await firstValueFrom(
      this.schedule.editReservations({ eventId: context.eventId, changes }),
    );
    row.acknowledge(shifts, changes, result, () => operator);
  }

  private errorMessage(error: unknown): string {
    return error instanceof Error
      ? error.message
      : 'Refresh the schedule and try again.';
  }
}
