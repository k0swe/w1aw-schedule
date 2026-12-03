import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { MatTooltip } from '@angular/material/tooltip';
import { By } from '@angular/platform-browser';
import { User } from 'firebase/auth';
import { Firestore, Timestamp } from 'firebase/firestore';
import { Functions } from 'firebase/functions';
import { of } from 'rxjs';
import {
  Shift,
  TWO_HOURS_IN_MS,
  UNIQUE_BAND_AND_MODE,
  shiftId,
} from 'w1aw-schedule-shared';

import { FUNCTIONS } from '../../firebase-rxjs';
import { ScheduleService } from '../schedule.service';
import { ScheduleCellComponent } from './schedule-cell.component';

describe('ScheduleCellComponent', () => {
  let component: ScheduleCellComponent;
  const mutateReservation = vi.fn();
  const dialogOpen = vi.fn();
  let fixture: ComponentFixture<ScheduleCellComponent>;

  beforeEach(async () => {
    mutateReservation.mockReset().mockReturnValue(of(undefined));
    dialogOpen.mockReset();
    const functionsMock = {} as Functions;
    const firestoreMock = {} as Firestore;
    const scheduleServiceMock = {
      mutateReservation,
      findShift: vi.fn().mockName('findShift').mockReturnValue(of(undefined)),
    };

    await TestBed.configureTestingModule({
      imports: [ScheduleCellComponent],
      providers: [
        { provide: MatDialog, useValue: { open: dialogOpen } },
        { provide: FUNCTIONS, useValue: functionsMock },
        { provide: Firestore, useValue: firestoreMock },
        { provide: ScheduleService, useValue: scheduleServiceMock },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(ScheduleCellComponent);
    component = fixture.componentInstance;
    component.timeslot = new Date('2026-05-27T00:00:00Z');
    component.band = '20';
    component.mode = 'phone';
    component.eventId = 'event-1';
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  describe('unique-band-and-mode', () => {
    const make = (
      band: string,
      mode: string,
      uid: string | null,
      callsign?: string,
    ): Shift => ({
      band,
      mode,
      time: Timestamp.fromDate(component.timeslot),
      reservedBy: uid,
      reservedDetails: callsign ? { callsign } : null,
    });
    beforeEach(() => {
      const inputs = {
        reservationPolicy: UNIQUE_BAND_AND_MODE,
        user: { uid: 'ben' } as User,
        userSettings: { callsign: 'W0BBB' },
        eventApproval: {
          status: 'Approved',
          multiShift: true,
          appliedAt: Timestamp.now(),
        },
        currentTimeMs: component.timeslot.getTime(),
        mode: 'digital',
        slotShifts: [
          make('20', 'digital', null),
          make('20', 'phone', 'alice', 'W0AAA'),
          make('40', 'digital', 'ben', 'W0BBB'),
        ],
      };
      for (const [key, value] of Object.entries(inputs))
        fixture.componentRef.setInput(key, value);
      fixture.detectChanges();
    });

    it('explains a hidden-mode band conflict on a focusable tooltip trigger, not a reserved cell', () => {
      const trigger = fixture.debugElement.query(By.directive(MatTooltip));
      expect(trigger.injector.get(MatTooltip).message).toBe(
        'W0AAA has 20 m reserved.',
      );
      expect(trigger.nativeElement.tabIndex).toBe(0);
      const button = trigger.nativeElement.querySelector('button');
      expect(button.disabled).toBe(true);
      expect(button.textContent).toContain('unavailable');
      expect(button.classList.contains('reserved-by-other')).toBe(false);
      component.toggleShift();
      expect(mutateReservation).not.toHaveBeenCalled();
    });

    it('prioritizes the single-shift explanation and includes the booking band and mode', () => {
      fixture.componentRef.setInput('eventApproval', {
        status: 'Approved',
        appliedAt: Timestamp.now(),
      });
      fixture.detectChanges();
      expect(component.unavailableReason()).toBe(
        'You have 40 m digital reserved.',
      );
    });

    it('explains mode conflicts and gracefully handles missing callsigns', () => {
      fixture.componentRef.setInput('slotShifts', [
        make('20', 'digital', null),
        make('80', 'digital', 'alice'),
      ]);
      fixture.detectChanges();
      expect(component.unavailableReason()).toBe(
        'Another operator has digital reserved.',
      );
    });

    it.each([
      ['80', 'digital'],
      ['40', 'cw'],
    ])('can reuse an own reservation: %s %s', (band, mode) => {
      const target = make(band, mode, null);
      fixture.componentRef.setInput('band', band);
      fixture.componentRef.setInput('mode', mode);
      fixture.componentRef.setInput('slotShifts', [
        ...component.slotShifts!,
        target,
      ]);
      fixture.detectChanges();
      expect(component.unavailableReason()).toBe('');
      component.toggleShift();
      expect(mutateReservation).toHaveBeenCalledWith({
        eventId: 'event-1',
        shiftId: shiftId(target),
        action: 'reserve',
        expectedVersion: null,
      });
    });

    it.each([true, false])(
      'assigns the callsign selected from the menu only on confirmation (%s)',
      async (confirmed) => {
        fixture.componentRef.setInput('isAdmin', true);
        fixture.componentRef.setInput('approvedUsers', [
          { id: 'casey-id', callsign: 'W0CCC' },
        ]);
        dialogOpen.mockReturnValue({ afterClosed: () => of(confirmed) });
        fixture.detectChanges();
        expect(component.buttonDisabled()).toBe(true);
        fixture.nativeElement
          .querySelector('[aria-label="Manage shift reservation"]')
          .click();
        fixture.detectChanges();
        await fixture.whenStable();
        const options = Array.from(
          document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
        );
        expect(options.map((option) => option.textContent?.trim())).toEqual([
          'W0CCC',
        ]);
        options[0].click();
        expect(dialogOpen).toHaveBeenCalledWith(expect.anything(), {
          data: {
            callsign: 'W0CCC',
            booked: false,
            shiftLabel: expect.any(String),
          },
        });
        if (confirmed) {
          expect(mutateReservation).toHaveBeenCalledWith({
            eventId: 'event-1',
            shiftId: shiftId(component.shift()!),
            action: 'assign',
            targetUid: 'casey-id',
            expectedVersion: null,
          });
        } else {
          expect(mutateReservation).not.toHaveBeenCalled();
        }
      },
    );
  });

  describe('isNotAllowed', () => {
    it('should return true for 30m phone', () => {
      component.band = '30';
      component.mode = 'phone';
      expect(component.isNotAllowed()).toBe(true);
    });

    it('should return false for 30m cw', () => {
      component.band = '30';
      component.mode = 'cw';
      expect(component.isNotAllowed()).toBe(false);
    });

    it('should return false for 20m phone', () => {
      component.band = '20';
      component.mode = 'phone';
      expect(component.isNotAllowed()).toBe(false);
    });
  });

  describe('buttonDisabled', () => {
    it('should be disabled for 30m phone regardless of other conditions', () => {
      component.band = '30';
      component.mode = 'phone';
      expect(component.buttonDisabled()).toBe(true);
    });

    it('should be disabled for past shifts', () => {
      component.currentTimeMs = component.timeslot.getTime() + TWO_HOURS_IN_MS;

      expect(component.buttonDisabled()).toBe(true);
    });

    it('should keep the admin menu trigger enabled for past shifts', () => {
      component.currentTimeMs = component.timeslot.getTime() + TWO_HOURS_IN_MS;
      fixture.componentRef.setInput('isAdmin', true);

      fixture.detectChanges();

      const buttons = fixture.debugElement.queryAll(By.css('button'));
      const primaryButton = buttons[0].nativeElement as HTMLButtonElement;
      const adminMenuButton = buttons[1].nativeElement as HTMLButtonElement;

      expect(primaryButton.disabled).toBe(true);
      expect(adminMenuButton.disabled).toBe(false);
    });
  });
});
