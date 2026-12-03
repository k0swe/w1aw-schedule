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
import { MatDivider } from '@angular/material/divider';
import { MatIcon } from '@angular/material/icon';
import {
  MatMenu,
  MatMenuContent,
  MatMenuItem,
  MatMenuTrigger,
} from '@angular/material/menu';
import { MatTooltip } from '@angular/material/tooltip';
import { firstValueFrom } from 'rxjs';
import { MODES, TWO_HOURS_IN_MS, shiftId } from 'w1aw-schedule-shared';

import type { ScheduleComponent } from './schedule.component';
import { ScheduleService } from './schedule.service';
import {
  AdminCancelTarget,
  PickerAxis,
  PickerChange,
  adminCancelTargets,
  pickerChoiceUnavailableReason,
  pickerSelection,
  planAdminAssignment,
  planAdminClear,
  planPickerToggle,
  visibleAdminSelection,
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
  imports: [
    DatePipe,
    MatButton,
    MatCheckbox,
    MatDivider,
    MatIcon,
    MatMenu,
    MatMenuContent,
    MatMenuItem,
    MatMenuTrigger,
    MatTooltip,
  ],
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

  readonly admin = computed(() => this.context().cellIsAdmin());
  readonly candidates = computed(() =>
    this.context()
      .cellApprovedUsers()
      .flatMap(({ id, callsign }) =>
        id && callsign ? [{ uid: id, callsign }] : [],
      ),
  );

  selectedOperator(value: string): string | undefined {
    const selected = this.row().adminDraft()[this.axis()];
    return selected?.value === value ? selected.callsign : undefined;
  }

  cancelTargets(value: string): AdminCancelTarget[] {
    return adminCancelTargets(this.shifts(), { axis: this.axis(), value });
  }

  cancelLabel(target: AdminCancelTarget): string {
    return `${target.callsign} — ${target.shifts.map(pairLabel).join(', ')}`;
  }

  clearAdminDraft(): void {
    this.row().adminDraft.update((draft) => ({
      ...draft,
      [this.axis()]: undefined,
    }));
    this.describeAdminDraft();
  }

  private describeAdminDraft(reason?: string): void {
    const row = this.row();
    const { band, mode } = row.adminDraft();
    if (band && mode && band.uid !== mode.uid) {
      row.adminStatus.set({
        kind: 'draft',
        text: `Not assigned — ${choiceLabel('mode', mode.value)}: ${mode.callsign}; ${choiceLabel('band', band.value)}: ${band.callsign}. Choose the same callsign.`,
      });
    } else if (reason) {
      row.adminStatus.set({ kind: 'error', text: `Not assigned — ${reason}` });
    } else if (band || mode) {
      const pick = (band ?? mode)!;
      row.adminStatus.set({
        kind: 'draft',
        text: `Not assigned — ${pick.callsign}: ${choiceLabel(band ? 'band' : 'mode', pick.value)}. Choose ${pick.callsign} on a ${band ? 'mode' : 'band'}.`,
      });
    } else row.adminStatus.set(undefined);
  }

  async assign(
    value: string,
    operator: { uid: string; callsign: string },
  ): Promise<void> {
    const row = this.row();
    if (!this.admin() || row.pending()) return;
    const shifts = this.shifts();
    const { nextSelection, changes, reason } = planAdminAssignment(
      { shifts, visibleBands: this.bands() },
      row.adminDraft(),
      { axis: this.axis(), value },
      operator,
    );
    row.adminDraft.set(nextSelection);
    if (!changes.length) {
      this.describeAdminDraft(reason);
      return;
    }
    const exact = shifts?.find(
      (shift) => shiftId(shift) === changes[0].shiftId,
    );
    if (!exact) return;
    const pair = pairLabel(exact);
    if (exact.reservedBy === operator.uid) {
      row.adminStatus.set({
        kind: 'saved',
        text: `Already assigned: ${pair} to ${operator.callsign}.`,
      });
      return;
    }
    const previous = exact.reservedBy
      ? exact.reservedDetails?.callsign || 'another operator'
      : undefined;
    row.pending.set(true);
    row.adminStatus.set({
      kind: 'pending',
      text: previous
        ? `Replacing ${previous} with ${operator.callsign} on ${pair}…`
        : `Assigning ${operator.callsign} on ${pair}…`,
    });
    try {
      await this.edit(row, changes, operator);
      if (exact.reservedBy === this.uid() || operator.uid === this.uid())
        row.draft.set(undefined);
      row.adminStatus.set({
        kind: 'saved',
        text: `Assigned: ${pair} to ${operator.callsign}${previous ? ` (replaced ${previous})` : ''}.`,
      });
    } catch (error) {
      row.adminStatus.set({
        kind: 'error',
        text: `Not assigned — ${this.errorMessage(error)}`,
      });
    } finally {
      row.pending.set(false);
    }
  }

  async cancel(value: string, target: AdminCancelTarget): Promise<void> {
    const row = this.row();
    if (!this.admin() || row.pending()) return;
    // Use the versions displayed in the menu. A refresh must not silently
    // widen the selected action to bookings the admin never saw.
    const { nextSelection, changes, reason } = planAdminClear(
      target.shifts,
      { axis: this.axis(), value },
      target.uid,
    );
    row.adminDraft.set(nextSelection);
    if (!changes.length) {
      row.adminStatus.set({ kind: 'error', text: `Not canceled — ${reason}` });
      return;
    }
    const label = this.cancelLabel(target);
    row.pending.set(true);
    row.adminStatus.set({ kind: 'pending', text: `Canceling ${label}…` });
    try {
      await this.edit(row, changes);
      if (target.uid === this.uid()) row.draft.set(undefined);
      row.adminStatus.set({ kind: 'saved', text: `Canceled: ${label}.` });
    } catch (error) {
      row.adminStatus.set({
        kind: 'error',
        text: `Not canceled — ${this.errorMessage(error)}`,
      });
    } finally {
      row.pending.set(false);
    }
  }

  constructor() {
    effect(() => {
      if (this.axis() !== 'band') return;
      const row = this.row();
      const adminDraft = row.adminDraft();
      const visibleAdmin = visibleAdminSelection(adminDraft, this.bands());
      if (visibleAdmin !== adminDraft) {
        row.adminDraft.set(visibleAdmin);
        if (!row.pending())
          row.adminStatus.set({
            kind: 'draft',
            text: 'Not assigned — hidden band selection cleared.',
          });
      }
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
          '[role="radio"]:not(:disabled)',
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
