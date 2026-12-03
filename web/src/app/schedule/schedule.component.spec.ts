import { TestbedHarnessEnvironment } from '@angular/cdk/testing/testbed';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MatCheckboxHarness } from '@angular/material/checkbox/testing';
import { MatMenuHarness } from '@angular/material/menu/testing';
import { ActivatedRoute, convertToParamMap } from '@angular/router';
import { provideRouter } from '@angular/router';
import { Auth } from 'firebase/auth';
import { Firestore, Timestamp } from 'firebase/firestore';
import { Functions } from 'firebase/functions';
import { BehaviorSubject, Subject, of, throwError } from 'rxjs';
import type { MockedObject } from 'vitest';
import {
  EventInfoWithId,
  Shift,
  UNIQUE_BAND_AND_MODE,
  shiftId,
} from 'w1aw-schedule-shared';

import { AuthenticationService } from '../authentication/authentication.service';
import { EventInfoService } from '../event-info/event-info.service';
import { AUTH, FUNCTIONS } from '../firebase-rxjs';
import { UserSettingsService } from '../user-settings/user-settings.service';
import { ScheduleComponent } from './schedule.component';
import { ScheduleService } from './schedule.service';

describe('ScheduleComponent', () => {
  let component: ScheduleComponent;
  let fixture: ComponentFixture<ScheduleComponent>;
  let eventInfoService: MockedObject<EventInfoService>;
  let mockEventInfo: EventInfoWithId;

  beforeEach(async () => {
    // Clear any persisted schedule params so tests start from a known state
    localStorage.removeItem('w1aw_schedule_params_test-event-id');
    localStorage.removeItem('w1aw_picker_groups_test-event-id');
    localStorage.removeItem('w1aw_show_reservations_test-event-id');

    const authMock = {} as Auth;
    const firestoreMock = {} as Firestore;
    const functionsMock = {} as Functions;
    const scheduleServiceMock = {
      editReservations: vi.fn(),
      findDayShifts: vi.fn().mockName('ScheduleService.findDayShifts'),
      findUserShifts: vi.fn().mockName('ScheduleService.findUserShifts'),
      findShift: vi.fn().mockName('ScheduleService.findShift'),
    } as unknown as MockedObject<ScheduleService>;
    scheduleServiceMock.findUserShifts.mockReturnValue(of([]));
    scheduleServiceMock.findShift.mockReturnValue(of(undefined));

    const authServiceMock = {
      user$: new BehaviorSubject({ uid: 'test-user' }),
      userIsAdmin: vi.fn().mockName('userIsAdmin').mockReturnValue(of(false)),
    } as unknown as MockedObject<AuthenticationService>;

    const userSettingsServiceMock = {
      userSettings$: new BehaviorSubject(null),
      settings$: new BehaviorSubject(null),
      init: vi.fn().mockName('init'),
      getApprovedUsers: vi
        .fn()
        .mockName('getApprovedUsers')
        .mockReturnValue(of([])),
      getUserEventApproval: vi
        .fn()
        .mockName('getUserEventApproval')
        .mockReturnValue(of(null)),
    };

    eventInfoService = {
      getEventInfo: vi.fn().mockName('EventInfoService.getEventInfo'),
      getEventBySlug: vi.fn().mockName('EventInfoService.getEventBySlug'),
    } as unknown as MockedObject<EventInfoService>;

    mockEventInfo = {
      id: 'test-event-id',
      name: 'Test Event',
      slug: 'test-event',
      coordinatorName: 'Test',
      coordinatorCallsign: 'TEST',
      eventCallsign: 'W1AW/0',
      admins: [],
      startTime: Timestamp.fromDate(new Date('2026-05-27T00:00:00Z')),
      endTime: Timestamp.fromDate(new Date('2026-06-02T23:59:59Z')),
      timeZoneId: 'America/Denver',
      googleCalendarId: 'test-calendar-id',
    };
    eventInfoService.getEventInfo.mockReturnValue(of(mockEventInfo));
    eventInfoService.getEventBySlug.mockReturnValue(of(mockEventInfo));

    const activatedRouteMock = {
      paramMap: of(convertToParamMap({ slug: 'test-event' })),
      snapshot: {
        queryParams: {},
      },
    };

    await TestBed.configureTestingModule({
      imports: [ScheduleComponent],
      providers: [
        provideRouter([]),
        { provide: AUTH, useValue: authMock },
        { provide: Firestore, useValue: firestoreMock },
        { provide: FUNCTIONS, useValue: functionsMock },
        { provide: ScheduleService, useValue: scheduleServiceMock },
        { provide: AuthenticationService, useValue: authServiceMock },
        { provide: EventInfoService, useValue: eventInfoService },
        { provide: UserSettingsService, useValue: userSettingsServiceMock },
        { provide: ActivatedRoute, useValue: activatedRouteMock },
      ],
    }).compileComponents();
  });

  it('shares all bands and modes in a day and discards old day availability on navigation', () => {
    mockEventInfo.reservationPolicy = UNIQUE_BAND_AND_MODE;
    const service = TestBed.inject(
      ScheduleService,
    ) as MockedObject<ScheduleService>;
    const first = new Subject<Shift[]>();
    const second = new Subject<Shift[]>();
    service.findDayShifts
      .mockReturnValueOnce(first)
      .mockReturnValueOnce(second);
    fixture = TestBed.createComponent(ScheduleComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    const day = component.viewDay;
    const shift: Shift = {
      band: '80',
      mode: 'digital',
      time: Timestamp.fromDate(day),
      reservedBy: 'other',
      reservedDetails: { callsign: 'W0AAA' },
    };
    expect(component.slotShifts(day)).toBeUndefined();
    first.next([shift]);
    expect(component.slotShifts(day)).toEqual([shift]);
    expect(service.findShift).not.toHaveBeenCalled();
    component.changeParams();
    expect(service.findDayShifts).toHaveBeenCalledTimes(1);
    component.goToPrevDay();
    expect(first.observed).toBe(false);
    expect(component.slotShifts(day)).toBeUndefined();
    second.next([]);
    expect(component.slotShifts(component.viewDay)).toEqual([]);
  });

  it('uses the same table with picker columns, drafts without writing, and moves atomically', async () => {
    mockEventInfo.reservationPolicy = UNIQUE_BAND_AND_MODE;
    mockEventInfo.startTime = Timestamp.fromDate(
      new Date('2099-01-01T00:00:00Z'),
    );
    mockEventInfo.endTime = Timestamp.fromDate(
      new Date('2099-01-01T23:59:59Z'),
    );
    const time = mockEventInfo.startTime;
    const shift = (band: string, mode: string): Shift => ({
      time,
      band,
      mode,
      reservedBy: null,
      reservedDetails: null,
    });
    const first = shift('20', 'phone');
    const second = shift('40', 'phone');
    const hiddenConflict: Shift = {
      ...shift('2', 'cw'),
      reservedBy: 'other',
      reservedDetails: { callsign: 'W0BBB' },
    };
    const service = TestBed.inject(
      ScheduleService,
    ) as MockedObject<ScheduleService>;
    service.findDayShifts.mockReturnValue(of([first, second, hiddenConflict]));
    service.editReservations.mockImplementation(({ changes }) =>
      of({
        versions: Object.fromEntries(
          changes.map((item) => [item.shiftId, 'ack-' + item.action]),
        ),
      }),
    );
    fixture = TestBed.createComponent(ScheduleComponent);
    component = fixture.componentInstance;
    component.cellUserSettings.set({ callsign: 'W0AAA' });
    component.cellEventApproval.set({ status: 'Approved', appliedAt: time });
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const table = root.querySelector('table')!;
    expect(root.querySelectorAll('table')).toHaveLength(1);
    expect(
      Array.from(table.querySelectorAll('th')).map((cell) =>
        cell.textContent?.trim(),
      ),
    ).toEqual(['UTC', component.timeZoneLabel, '', 'Modes', 'Bands']);
    const row = table.querySelector('tbody tr')!;
    const radio = (label: string) =>
      Array.from(
        row.querySelectorAll<HTMLButtonElement>('[role="radio"]'),
      ).find((button) => button.textContent?.trim() === label)!;
    const blocked = radio('CW');
    expect(blocked.disabled).toBe(true);
    expect(blocked.classList.contains('mat-mdc-button-disabled')).toBe(true);
    expect(radio('Phone').disabled).toBe(false);
    const explanation = blocked.closest<HTMLElement>(
      '[aria-label="CW, unavailable"]',
    )!;
    expect(explanation.tabIndex).toBe(0);
    expect(
      explanation
        .getAttribute('aria-describedby')
        ?.split(/\s+/)
        .map((id) => document.getElementById(id)?.textContent)
        .join(' '),
    ).toContain('W0BBB has cw reserved.');
    blocked.click();
    expect(service.editReservations).not.toHaveBeenCalled();
    radio('Phone').click();
    fixture.detectChanges();
    expect(row.textContent).toContain('Not saved — choose a band.');
    expect(service.editReservations).not.toHaveBeenCalled();
    radio('20 m').click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(row.textContent).toContain('Saved: 20 m Phone');
    expect(service.editReservations).toHaveBeenLastCalledWith({
      eventId: 'test-event-id',
      changes: [
        { action: 'reserve', shiftId: shiftId(first), expectedVersion: null },
      ],
    });
    service.editReservations.mockImplementationOnce(() =>
      throwError(() => new Error('W0BBB has 40 m reserved.')),
    );
    radio('40 m').click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(row.textContent).toContain('Not saved — W0BBB has 40 m reserved.');
    expect(row.textContent).toContain('Saved: 20 m Phone');
    expect(radio('20 m').getAttribute('aria-checked')).toBe('true');
    radio('40 m').click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(row.textContent).toContain('Saved: 40 m Phone');
    expect(service.editReservations).toHaveBeenLastCalledWith({
      eventId: 'test-event-id',
      changes: [
        {
          action: 'cancel',
          shiftId: shiftId(first),
          expectedVersion: 'ack-reserve',
        },
        { action: 'reserve', shiftId: shiftId(second), expectedVersion: null },
      ],
    });
    component.setPickerGroup('Low HF', false);
    fixture.detectChanges();
    expect(radio('40 m')).toBeUndefined();
    expect(row.textContent).toContain('Saved: 40 m Phone');
    expect(service.editReservations).toHaveBeenCalledTimes(3);
    expect(localStorage.getItem('w1aw_picker_groups_test-event-id')).toBe(
      '["Hi HF"]',
    );
  });

  it('optionally displays all confirmed reservations grouped by operator', async () => {
    mockEventInfo.reservationPolicy = UNIQUE_BAND_AND_MODE;
    mockEventInfo.startTime = Timestamp.fromDate(
      new Date('2099-01-01T00:00:00Z'),
    );
    mockEventInfo.endTime = Timestamp.fromDate(
      new Date('2099-01-01T23:59:59Z'),
    );
    const time = mockEventInfo.startTime;
    const shift = (
      band: string,
      mode: string,
      uid: string,
      callsign?: string,
    ): Shift => ({
      time,
      band,
      mode,
      reservedBy: uid,
      reservedDetails: callsign ? { callsign } : {},
    });
    const service = TestBed.inject(
      ScheduleService,
    ) as MockedObject<ScheduleService>;
    const shifts = new BehaviorSubject<Shift[]>([]);
    service.findDayShifts.mockReturnValue(shifts);
    fixture = TestBed.createComponent(ScheduleComponent);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const toggle = await TestbedHarnessEnvironment.loader(fixture).getHarness(
      MatCheckboxHarness.with({ label: 'Show reservations' }),
    );
    expect(await toggle.isChecked()).toBe(false);
    expect(root.querySelector('.mat-column-pickerReservations')).toBeNull();
    await toggle.check();
    expect(root.querySelector('thead th:last-child')?.textContent?.trim()).toBe(
      'Reservations',
    );
    const cell = () =>
      root.querySelector('tbody tr:first-child .mat-column-pickerReservations');
    expect(cell()?.textContent).toContain('No reservations');
    shifts.next([
      shift('40', 'cw', 'a', 'W0AAA'),
      shift('2', 'cw', 'a', 'W0AAA'),
      shift('20', 'phone', 'b', 'W0BBB'),
      shift('17', 'digital', 'c', 'W0CCC'),
      shift('6', 'phone', 'd'),
    ]);
    fixture.detectChanges();
    expect(
      Array.from(cell()!.querySelectorAll('li'), (item) =>
        item.textContent?.trim(),
      ),
    ).toEqual([
      'Unknown callsign – 6 m Phone',
      'W0AAA – 40 m CW, 2 m CW',
      'W0BBB – 20 m Phone',
      'W0CCC – 17 m Digital',
    ]);
    expect(
      Array.from(cell()!.querySelectorAll('.reservation-callsign'), (item) =>
        item.textContent?.trim(),
      ),
    ).toEqual(['W0AAA', 'W0BBB', 'W0CCC']);
    expect(fixture.componentInstance.visiblePickerBands()).not.toContain('2');
    const restored = TestBed.createComponent(ScheduleComponent);
    restored.detectChanges();
    expect(restored.componentInstance.showReservations()).toBe(true);
    restored.destroy();
    await toggle.uncheck();
    expect(root.querySelector('.mat-column-pickerReservations')).toBeNull();
    expect(service.editReservations).not.toHaveBeenCalled();
  });

  it('keeps admin cancel and assign separate, then clears and replaces only the intended pairs', async () => {
    mockEventInfo.reservationPolicy = UNIQUE_BAND_AND_MODE;
    const time = Timestamp.fromDate(new Date('2099-01-01T00:00:00Z'));
    mockEventInfo.startTime = time;
    mockEventInfo.endTime = Timestamp.fromDate(
      new Date('2099-01-01T23:59:59Z'),
    );
    const shift = (
      band: string,
      mode: string,
      reservedBy: string,
      callsign: string,
    ): Shift => ({
      time,
      band,
      mode,
      reservedBy,
      reservedDetails: { callsign },
      reservationVersion: band + mode,
    });
    const visible = shift('80', 'cw', 'former', 'W0OLD');
    const hidden = shift('2', 'cw', 'former', 'W0OLD');
    const unrelated = shift('80', 'digital', 'former', 'W0OLD');
    const replace = shift('20', 'cw', 'first', 'W0AAA');
    const service = TestBed.inject(
      ScheduleService,
    ) as MockedObject<ScheduleService>;
    service.findDayShifts.mockReturnValue(
      of([visible, hidden, unrelated, replace]),
    );
    service.editReservations.mockImplementation(({ changes }) =>
      of({
        versions: Object.fromEntries(
          changes.map((item) => [item.shiftId, 'ack-' + item.action]),
        ),
      }),
    );
    fixture = TestBed.createComponent(ScheduleComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    const harness = TestbedHarnessEnvironment.loader(fixture);
    const menu = (label: string) =>
      harness.getHarness(
        MatMenuHarness.with({
          selector: `[aria-label="Manage ${label} at 00:00 UTC"]`,
        }),
      );
    expect(await harness.getAllHarnesses(MatMenuHarness)).toHaveLength(0);
    component.cellIsAdmin.set(true);
    component.cellApprovedUsers.set([
      { id: 'first', callsign: 'W0AAA' },
      { id: 'second', callsign: 'W0BBB' },
    ]);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const cw = await menu('CW');
    await cw.open();
    expect(document.querySelector('[role="menu"]')?.textContent).toContain(
      'Current reservations — cancel',
    );
    expect(document.querySelector('[role="menu"]')?.textContent).toContain(
      'Assignment candidates',
    );
    expect(
      await Promise.all(
        (await cw.getItems()).map(async (item) =>
          (await item.getText()).trim(),
        ),
      ),
    ).toEqual([
      'Cancel W0AAA — 20 m CW',
      'Cancel W0OLD — 80 m CW, 2 m CW',
      'Assign W0AAA',
      'Assign W0BBB',
    ]);
    await cw.clickItem({ text: 'Assign W0BBB' });
    expect(root.textContent).toContain(
      'Not assigned — W0BBB: CW. Choose W0BBB on a band.',
    );
    expect(service.editReservations).not.toHaveBeenCalled();
    const band = await menu('20 m');
    await band.open();
    await band.clickItem({ text: 'Assign W0AAA' });
    expect(root.textContent).toContain('Choose the same callsign.');
    expect(service.editReservations).not.toHaveBeenCalled();
    await band.open();
    await band.clickItem({ text: 'Assign W0BBB' });
    expect(root.textContent).toContain(
      'Assigned: 20 m CW to W0BBB (replaced W0AAA).',
    );
    expect(service.editReservations).toHaveBeenLastCalledWith({
      eventId: 'test-event-id',
      changes: [
        {
          shiftId: shiftId(replace),
          action: 'assign',
          expectedVersion: '20cw',
          targetUid: 'second',
        },
      ],
    });
    await cw.open();
    await cw.clickItem({ text: 'Cancel W0OLD — 80 m CW, 2 m CW' });
    expect(root.textContent).toContain('Canceled: W0OLD — 80 m CW, 2 m CW.');
    expect(service.editReservations).toHaveBeenLastCalledWith({
      eventId: 'test-event-id',
      changes: [
        { shiftId: shiftId(visible), action: 'clear', expectedVersion: '80cw' },
        { shiftId: shiftId(hidden), action: 'clear', expectedVersion: '2cw' },
      ],
    });
    expect(
      component
        .pickerRow(time.toDate())
        .shifts([visible, hidden, unrelated, replace])
        .map((shift) => shift.reservedBy),
    ).toEqual([null, null, 'former', 'second']);
  });

  it('should create', async () => {
    fixture = TestBed.createComponent(ScheduleComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();

    await fixture.whenStable();
    fixture.detectChanges();
    const headers = Array.from(
      fixture.nativeElement.querySelectorAll('th') as NodeListOf<HTMLElement>,
    );
    expect(headers.map((header) => header.textContent?.trim())).toContain(
      '20m phone',
    );
    expect(fixture.nativeElement.textContent).not.toContain(
      'Show reservations',
    );
    expect(component).toBeTruthy();
  });

  describe('getNearestDayInEventRange', () => {
    beforeEach(() => {
      fixture = TestBed.createComponent(ScheduleComponent);
      component = fixture.componentInstance;
    });

    it('should return event start date when today is before the event', () => {
      // Set event dates far in the future to ensure today is always before the event
      component.eventStartTime = new Date('2099-05-27T00:00:00Z');
      component.eventEndTime = new Date('2099-06-02T23:59:59Z');

      const result = component['getNearestDayInEventRange']();

      // Result should be event start date normalized to midnight UTC
      const expectedDate = new Date(Date.UTC(2099, 4, 27, 0, 0, 0, 0)); // May 27, 2099
      expect(result.getTime()).toBe(expectedDate.getTime());
    });

    it('should return event end date when today is after the event', () => {
      // Set event dates in the past
      component.eventStartTime = new Date('2023-05-27T00:00:00Z');
      component.eventEndTime = new Date('2023-06-02T23:59:59Z');

      const result = component['getNearestDayInEventRange']();

      // Result should be event end date normalized to midnight UTC
      const expectedDate = new Date(Date.UTC(2023, 5, 2, 0, 0, 0, 0)); // June 2, 2023
      expect(result.getTime()).toBe(expectedDate.getTime());
    });

    it('should return today when today is during the event', () => {
      // Set event dates to span today
      const now = new Date();
      const yesterday = new Date(now);
      yesterday.setDate(yesterday.getDate() - 1);
      const tomorrow = new Date(now);
      tomorrow.setDate(tomorrow.getDate() + 1);

      component.eventStartTime = yesterday;
      component.eventEndTime = tomorrow;

      const result = component['getNearestDayInEventRange']();

      // Result should be today normalized to midnight UTC
      const expectedDate = new Date(
        Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
      );
      expect(result.getTime()).toBe(expectedDate.getTime());
    });

    it('should handle event spanning multiple days', () => {
      // Set event dates to span a week in the past
      component.eventStartTime = new Date('2023-05-27T12:00:00Z');
      component.eventEndTime = new Date('2023-06-02T18:30:00Z');

      const result = component['getNearestDayInEventRange']();

      // Result should be event end date normalized to midnight UTC
      const expectedDate = new Date(Date.UTC(2023, 5, 2, 0, 0, 0, 0)); // June 2, 2023
      expect(result.getTime()).toBe(expectedDate.getTime());
    });
  });

  describe('date navigation with query params', () => {
    it('should use query param day when provided', async () => {
      const activatedRoute = TestBed.inject(ActivatedRoute);
      activatedRoute.snapshot.queryParams = { day: '2026-05-29' };

      fixture = TestBed.createComponent(ScheduleComponent);
      component = fixture.componentInstance;
      fixture.detectChanges();

      await fixture.whenStable();
      const expectedDate = new Date('2026-05-29');
      expect(component.viewDay.toISOString().split('T')[0]).toBe(
        expectedDate.toISOString().split('T')[0],
      );
    });

    it('should calculate nearest day when no query param provided', () => {
      // Freeze time to before the event start (2026-05-27) so the component
      // always selects the event start date as the nearest day
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));

      try {
        const activatedRoute = TestBed.inject(ActivatedRoute);
        activatedRoute.snapshot.queryParams = {};

        fixture = TestBed.createComponent(ScheduleComponent);
        component = fixture.componentInstance;
        fixture.detectChanges();

        // Should default to event start since mocked today is before 2026-05-27
        const expectedDate = new Date(Date.UTC(2026, 4, 27, 0, 0, 0, 0));
        expect(component.viewDay.getTime()).toBe(expectedDate.getTime());
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('today button behavior', () => {
    beforeEach(() => {
      fixture = TestBed.createComponent(ScheduleComponent);
      component = fixture.componentInstance;
    });

    it('should go to today in UTC when goToToday is called', () => {
      component.viewDay = new Date('2026-05-29T00:00:00Z');

      component.goToToday();

      const now = new Date();
      const expectedDate = new Date(
        Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
      );
      expect(component.viewDay.getTime()).toBe(expectedDate.getTime());
    });

    it('should report true for isViewingToday when viewDay is today in UTC', () => {
      const now = new Date();
      component.viewDay = new Date(
        Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
      );

      expect(component.isViewingToday()).toBe(true);
    });

    it('should report false for isViewingToday when viewDay is not today in UTC', () => {
      const now = new Date();
      component.viewDay = new Date(
        Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 1),
      );

      expect(component.isViewingToday()).toBe(false);
    });
  });

  describe('Google Calendar link', () => {
    it('should construct Google Calendar link when googleCalendarId is provided', async () => {
      fixture = TestBed.createComponent(ScheduleComponent);
      component = fixture.componentInstance;
      fixture.detectChanges();

      await fixture.whenStable();
      expect(component.googleCalendarLink).toBeDefined();
      expect(component.googleCalendarLink).toContain(
        'test-calendar-id@import.calendar.google.com',
      );
      expect(component.googleCalendarLink).toContain('ctz=America%2FDenver');
      expect(component.googleCalendarLink).toContain('mode=WEEK');
      expect(component.googleCalendarLink).toContain(
        'dates=20260527%2F20260602',
      );
    });

    it('should set googleCalendarLink to undefined when googleCalendarId is missing', async () => {
      const eventInfoWithoutCalendar = {
        ...mockEventInfo,
        googleCalendarId: undefined,
      };
      eventInfoService.getEventInfo.mockReturnValue(
        of(eventInfoWithoutCalendar),
      );

      fixture = TestBed.createComponent(ScheduleComponent);
      component = fixture.componentInstance;
      fixture.detectChanges();

      await fixture.whenStable();
      expect(component.googleCalendarLink).toBeUndefined();
    });
  });

  describe('row highlighting', () => {
    beforeEach(() => {
      fixture = TestBed.createComponent(ScheduleComponent);
      component = fixture.componentInstance;
    });

    afterEach(() => {
      fixture.destroy();
    });

    it('should mark the active two-hour slot as the current shift', () => {
      component.currentTimeMs = new Date('2026-05-27T01:30:00Z').getTime();

      expect(component.getShiftRowState(new Date('2026-05-27T00:00:00Z'))).toBe(
        'current',
      );
    });

    it('should mark finished two-hour slots as past shifts', () => {
      component.currentTimeMs = new Date('2026-05-27T02:00:00Z').getTime();

      expect(component.getShiftRowState(new Date('2026-05-27T00:00:00Z'))).toBe(
        'past',
      );
    });

    it('should leave future shifts unhighlighted', () => {
      component.currentTimeMs = new Date('2026-05-27T01:30:00Z').getTime();

      expect(component.getShiftRowState(new Date('2026-05-27T02:00:00Z'))).toBe(
        'future',
      );
    });
  });
});
