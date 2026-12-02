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
import { MatIcon } from '@angular/material/icon';
import { MatMenu, MatMenuItem, MatMenuTrigger } from '@angular/material/menu';
import { MatTooltip } from '@angular/material/tooltip';
import { User } from 'firebase/auth';
import { EventApproval, Shift, TWO_HOURS_IN_MS } from 'w1aw-schedule-shared';

import { UserSettings } from '../../user-settings/user-settings.service';
import { ScheduleService } from '../schedule.service';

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

  shift = signal<Shift | undefined>(undefined);

  ngOnInit(): void {
    this.scheduleService
      .findShift(this.timeslot, this.band, this.mode, this.eventId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (sh) => this.shift.set(sh),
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
    if (this.isNotAllowed()) return 'Phone is not available on 30 m.';
    if (this.isPastShift()) return 'This shift has ended.';
    if (shift?.reservedBy && shift.reservedBy === uid) return '';
    if (!shift) return 'This shift is not available.';
    if (!uid) return 'Sign in to reserve a shift.';
    if (!this.userSettings?.callsign)
      return 'Set your callsign to reserve a shift.';
    if (this.eventApproval?.status !== 'Approved')
      return 'You need approval for this event.';
    if (shift.reservedBy) return ''; // Preserve legacy exact-cell interactions.
    const own = this.userShifts.find(
      (s) => s.time.toMillis() === this.timeslot.getTime(),
    );
    return own && !this.eventApproval.multiShift
      ? `You have ${own.band} m ${own.mode} reserved.`
      : '';
  }

  buttonDisabled(): boolean {
    return !!this.unavailableReason();
  }

  reserveFor(userId: string) {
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
    const shift = this.shift();
    const userId = this.user?.uid;
    if (!shift || !userId) {
      console.error(
        'Cannot clear reservation: shift not found or user not authenticated',
      );
      return;
    }
    this.scheduleService.cancelShift(shift, userId, this.eventId).subscribe();
  }
}
