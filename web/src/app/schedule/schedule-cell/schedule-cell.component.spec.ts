import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MatTooltip } from '@angular/material/tooltip';
import { By } from '@angular/platform-browser';
import { User } from 'firebase/auth';
import { Firestore, Timestamp } from 'firebase/firestore';
import { Functions } from 'firebase/functions';
import { of } from 'rxjs';
import { TWO_HOURS_IN_MS } from 'w1aw-schedule-shared';

import { FUNCTIONS } from '../../firebase-rxjs';
import { ScheduleService } from '../schedule.service';
import { ScheduleCellComponent } from './schedule-cell.component';

describe('ScheduleCellComponent', () => {
  let component: ScheduleCellComponent;
  let fixture: ComponentFixture<ScheduleCellComponent>;

  beforeEach(async () => {
    const functionsMock = {} as Functions;
    const firestoreMock = {} as Firestore;
    const scheduleServiceMock = {
      findShift: vi.fn().mockName('findShift').mockReturnValue(of(undefined)),
    };

    await TestBed.configureTestingModule({
      imports: [ScheduleCellComponent],
      providers: [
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

  it('explains a single-shift limit on a focusable tooltip rather than marking the cell booked', () => {
    const time = Timestamp.fromDate(component.timeslot);
    component.shift.set({
      time,
      band: '20',
      mode: 'phone',
      reservedBy: null,
      reservedDetails: null,
    });
    fixture.componentRef.setInput('currentTimeMs', time.toMillis());
    fixture.componentRef.setInput('user', { uid: 'operator' } as User);
    fixture.componentRef.setInput('userSettings', { callsign: 'W0AAA' });
    fixture.componentRef.setInput('eventApproval', {
      status: 'Approved',
      appliedAt: time,
    });
    fixture.componentRef.setInput('userShifts', [
      {
        time,
        band: '40',
        mode: 'digital',
        reservedBy: 'operator',
        reservedDetails: null,
      },
    ]);
    fixture.detectChanges();
    const trigger = fixture.debugElement.query(By.directive(MatTooltip));
    expect(trigger.injector.get(MatTooltip).message).toBe(
      'You have 40 m digital reserved.',
    );
    expect(trigger.nativeElement.tabIndex).toBe(0);
    const button = trigger.nativeElement.querySelector('button');
    expect(button.disabled).toBe(true);
    expect(button.textContent).toContain('unavailable');
    expect(button.classList.contains('reserved-by-other')).toBe(false);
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
