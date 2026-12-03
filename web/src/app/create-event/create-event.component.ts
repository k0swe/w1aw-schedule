import {
  ChangeDetectionStrategy,
  Component,
  inject,
  signal,
} from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButton } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { Router } from '@angular/router';
import {
  CreateEventResult,
  ReservationPolicy,
  TWO_HOURS_IN_MS,
  UNIQUE_BAND_AND_MODE,
} from 'w1aw-schedule-shared';

import { CreateEventService } from './create-event.service';

@Component({
  selector: 'kel-create-event',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    ReactiveFormsModule,
    MatButton,
    MatCardModule,
    MatFormFieldModule,
    MatInputModule,
  ],
  templateUrl: './create-event.component.html',
  styleUrls: ['./create-event.component.scss'],
})
export class CreateEventComponent {
  private fb = inject(FormBuilder);
  private service = inject(CreateEventService);
  private router = inject(Router);

  saving = signal(false);
  error = signal('');
  createdEvent = signal<CreateEventResult | null>(null);
  readonly uniqueBandAndMode = UNIQUE_BAND_AND_MODE;
  form = this.fb.nonNullable.group({
    name: ['', [Validators.required, Validators.maxLength(200)]],
    slug: [
      '',
      [
        Validators.required,
        Validators.maxLength(100),
        Validators.pattern(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
      ],
    ],
    coordinatorName: ['', [Validators.required, Validators.maxLength(200)]],
    coordinatorCallsign: ['', [Validators.required, Validators.maxLength(30)]],
    eventCallsign: ['', [Validators.required, Validators.maxLength(30)]],
    startTime: ['', Validators.required],
    endTime: ['', Validators.required],
    timeZoneId: [
      'America/Denver',
      [Validators.required, Validators.maxLength(100)],
    ],
    admins: [''],
    googleCalendarId: ['', Validators.maxLength(500)],
    reservationPolicy: this.fb.nonNullable.control<'' | ReservationPolicy>(''),
  });

  async createEvent(): Promise<void> {
    if (this.saving() || this.createdEvent()) return;
    this.error.set('');
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      this.error.set(
        'Complete all required fields and use a lowercase, hyphen-separated slug.',
      );
      return;
    }
    const { reservationPolicy, ...value } = this.form.getRawValue();
    // datetime-local intentionally represents UTC, not the browser's timezone.
    const startTime = Date.parse(`${value.startTime}Z`);
    const endTime = Date.parse(`${value.endTime}Z`);
    if (
      !Number.isFinite(startTime) ||
      !Number.isFinite(endTime) ||
      startTime % TWO_HOURS_IN_MS !== 0 ||
      endTime <= startTime ||
      (endTime - startTime) % TWO_HOURS_IN_MS !== 0
    ) {
      this.error.set(
        'Use two-hour UTC boundaries (00:00, 02:00, etc.). End time must be after start time.',
      );
      return;
    }
    try {
      new Intl.DateTimeFormat('en-US', {
        timeZone: value.timeZoneId.trim(),
      }).format();
    } catch {
      this.error.set('Enter a valid IANA timezone, such as America/Denver.');
      return;
    }

    this.saving.set(true);
    try {
      const event = await this.service.createEvent({
        ...value,
        startTime,
        endTime,
        admins: value.admins.split(/[\s,]+/).filter(Boolean),
        ...(reservationPolicy ? { reservationPolicy } : {}),
      });
      this.createdEvent.set(event);
      this.form.disable();
    } catch (error: unknown) {
      this.error.set(
        error instanceof Error
          ? error.message
          : 'Unable to create event. Please try again.',
      );
    } finally {
      this.saving.set(false);
    }
  }

  initializeShifts(): void {
    const event = this.createdEvent();
    if (event) {
      void this.router.navigate(['/init-shifts'], {
        queryParams: { eventId: event.eventId },
      });
    }
  }
}
