import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  Input,
  OnInit,
  inject,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { MatButton, MatIconButton } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { MatIcon } from '@angular/material/icon';
import { MatMenu, MatMenuItem, MatMenuTrigger } from '@angular/material/menu';
import { MatSnackBar } from '@angular/material/snack-bar';
import { MatTooltip } from '@angular/material/tooltip';
import { User } from 'firebase/auth';
import {
  EventApproval,
  ReservationPolicy,
  ReservationRequest,
  Shift,
  TWO_HOURS_IN_MS,
  UNIQUE_BAND_AND_MODE,
  formatReservationConflict,
  reservationConflict,
  shiftId,
} from 'w1aw-schedule-shared';

import { UserSettings } from '../../user-settings/user-settings.service';
import { ScheduleService } from '../schedule.service';
import { AssignShiftDialogComponent } from './assign-shift-dialog.component';

@Component({
  selector: 'kel-schedule-cell',
  templateUrl: './schedule-cell.component.html',
  styleUrls: ['./schedule-cell.component.scss'],
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    MatButton,
    MatIconButton,
    MatMenuTrigger,
    MatIcon,
    MatMenu,
    MatMenuItem,
    MatTooltip,
  ],
})
export class ScheduleCellComponent implements OnInit {
  private scheduleService = inject(ScheduleService);
  private dialog = inject(MatDialog);
  private snackBar = inject(MatSnackBar);
  private destroyRef = inject(DestroyRef);

  @Input() timeslot!: Date;
  @Input() band!: string;
  @Input() mode!: string;
  @Input() userShifts: Shift[] = [];
  @Input() eventId!: string;
  @Input() currentTimeMs = Date.now();
  @Input() user: User | null = null;
  @Input() userSettings: UserSettings = {};
  @Input() isAdmin = false;
  @Input() approvedUsers: UserSettings[] = [];
  @Input() eventApproval: EventApproval | undefined = undefined;

  @Input() reservationPolicy?: ReservationPolicy;
  @Input() slotShifts?: Shift[];

  private bandModePairShift = signal<Shift | undefined>(undefined);
  busy = signal(false);

  usesPolicy(): boolean {
    return this.reservationPolicy === UNIQUE_BAND_AND_MODE;
  }

  shift(): Shift | undefined {
    return this.usesPolicy()
      ? this.slotShifts?.find(
          (shift) => shift.band === this.band && shift.mode === this.mode,
        )
      : this.bandModePairShift();
  }

  ngOnInit(): void {
    if (
      this.reservationPolicy !== undefined &&
      this.reservationPolicy !== 'band-mode-pair'
    )
      return;
    this.scheduleService
      .findShift(this.timeslot, this.band, this.mode, this.eventId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (sh) => this.bandModePairShift.set(sh),
        error: (err) =>
          console.error('[ScheduleCellComponent] findShift error', err),
      });
  }

  toggleShift() {
    if (this.buttonDisabled()) return;
    const shift = this.shift();
    const userId = this.user?.uid;
    const userDetails = this.userSettings;

    if (!userId || !userDetails) {
      console.error(
        'Cannot toggle shift: user not authenticated or settings not loaded',
      );
      return;
    }

    if (!shift) {
      console.error(
        'Cannot toggle shift: shift has not been created by an administrator',
      );
      return;
    }

    if (this.usesPolicy()) {
      this.mutate(shift, shift.reservedBy ? 'cancel' : 'reserve');
      return;
    }

    if (!shift.reservedBy) {
      // If it's open and we want to reserve
      this.scheduleService
        .reserveShift(shift, userId, userDetails, this.eventId)
        .subscribe();
    } else if (shift.reservedBy == userId || this.isAdmin) {
      // If it's ours (or we're an admin) and we want to cancel
      this.scheduleService.cancelShift(shift, userId, this.eventId).subscribe();
    }
  }

  isReservedByUser(): boolean {
    return !!this.user && this.shift()?.reservedBy === this.user.uid;
  }

  isReservedByOther(): boolean {
    const reservedBy = this.shift()?.reservedBy;
    return reservedBy != null && reservedBy != this.user?.uid;
  }

  isNotAllowed(): boolean {
    // 30 meters has no phone allocation; those shifts are never schedulable
    return this.band === '30' && this.mode === 'phone';
  }

  isPastShift(): boolean {
    if (!this.timeslot) {
      return false;
    }

    return this.timeslot.getTime() + TWO_HOURS_IN_MS <= this.currentTimeMs;
  }

  unavailableReason(): string {
    const shift = this.shift();
    const uid = this.user?.uid;
    if (shift?.reservedBy && shift.reservedBy !== uid && this.usesPolicy()) {
      return `${shift.reservedDetails?.callsign || 'Another operator'} has this shift reserved.`;
    }
    if (
      this.reservationPolicy !== undefined &&
      !this.usesPolicy() &&
      this.reservationPolicy !== 'band-mode-pair'
    ) {
      return 'Reservation policy is not supported.';
    }
    if (this.isNotAllowed()) return 'Phone is not available on 30 m.';
    if (this.isPastShift()) return 'This shift has ended.';
    if (shift?.reservedBy && shift.reservedBy === uid) return '';
    if (this.usesPolicy() && !this.slotShifts)
      return 'Shift availability is not yet known.';
    if (!shift) return 'This shift is not available.';
    if (!uid) return 'Sign in to reserve a shift.';
    if (!this.userSettings?.callsign)
      return 'Set your callsign to reserve a shift.';
    if (this.eventApproval?.status !== 'Approved')
      return 'You need approval for this event.';

    if (this.usesPolicy()) {
      const occupied = this.slotShifts!.flatMap((booking) =>
        booking.reservedBy
          ? [
              {
                band: booking.band,
                mode: booking.mode,
                reservedBy: booking.reservedBy,
                callsign: booking.reservedDetails?.callsign,
              },
            ]
          : [],
      );
      const conflict = reservationConflict(
        shift,
        uid,
        this.eventApproval.multiShift === true,
        occupied,
      );
      return conflict ? formatReservationConflict(conflict) : '';
    }

    if (shift.reservedBy) return ''; // Preserve band-mode-pair exact-cell interactions.
    const own = this.userShifts.find(
      (s) => s.time.toMillis() === this.timeslot.getTime(),
    );
    return own && !this.eventApproval.multiShift
      ? `You have ${own.band} m ${own.mode} reserved.`
      : '';
  }

  buttonDisabled(): boolean {
    return this.busy() || !!this.unavailableReason();
  }

  private mutate(
    shift: Shift,
    action: ReservationRequest['action'],
    targetUid?: string,
  ): void {
    if (this.busy()) return;
    this.busy.set(true);
    this.scheduleService
      .mutateReservation({
        eventId: this.eventId,
        shiftId: shiftId(shift),
        expectedVersion: shift.reservationVersion ?? null,
        action,
        ...(targetUid ? { targetUid } : {}),
      })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        complete: () => this.busy.set(false),
        error: (error: unknown) => {
          this.busy.set(false);
          const message =
            error instanceof Error
              ? error.message
              : 'Unable to update the reservation.';
          this.snackBar.open(message, 'Dismiss', { duration: 6000 });
        },
      });
  }

  private openAssignment(user: UserSettings): void {
    const shift = this.shift();
    const { id, callsign } = user;
    if (
      !shift ||
      !id ||
      !callsign ||
      !this.isAdmin ||
      !this.usesPolicy() ||
      this.busy()
    )
      return;
    this.dialog
      .open(AssignShiftDialogComponent, {
        data: {
          callsign,
          booked: !!shift.reservedBy,
          shiftLabel: `${this.band} m ${this.mode} · ${this.timeslot.toISOString()}`,
        },
      })
      .afterClosed()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((confirmed?: boolean) => {
        if (confirmed === true) this.mutate(shift, 'assign', id);
      });
  }

  reserveFor(userId: string) {
    if (!this.isAdmin) return;
    if (this.usesPolicy()) {
      const user = this.approvedUsers.find(
        (candidate) => candidate.id === userId,
      );
      if (user) this.openAssignment(user);
      return;
    }
    const shift = this.shift();
    if (!shift) {
      console.error(
        'Cannot reserve shift: shift has not been created by an administrator',
      );
      return;
    }
    const userDetails = this.approvedUsers.find((u) => u.id === userId);
    if (!userDetails) {
      console.error(`User ${userId} not found in approved users list`);
      return;
    }
    this.scheduleService
      .reserveShift(shift, userId, userDetails, this.eventId)
      .subscribe();
  }

  clearReservation() {
    if (!this.isAdmin) return;
    const shift = this.shift();
    const userId = this.user?.uid;
    if (!shift || !userId) {
      console.error(
        'Cannot clear reservation: shift not found or user not authenticated',
      );
      return;
    }
    if (this.usesPolicy()) {
      this.mutate(shift, 'clear');
    } else {
      this.scheduleService.cancelShift(shift, userId, this.eventId).subscribe();
    }
  }
}
