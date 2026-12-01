import { TestBed } from '@angular/core/testing';
import { MatSelect } from '@angular/material/select';
import { By } from '@angular/platform-browser';
import { Router } from '@angular/router';
import { RouterTestingModule } from '@angular/router/testing';
import { Timestamp } from 'firebase/firestore';
import { of } from 'rxjs';
import type { MockedObject } from 'vitest';
import { EventInfoWithId } from 'w1aw-schedule-shared';

import { AppComponent } from './app.component';
import { AuthenticationService } from './authentication/authentication.service';
import { EventInfoService } from './event-info/event-info.service';

describe('AppComponent', () => {
  let mockAuthService: MockedObject<AuthenticationService>;
  let mockEventInfoService: MockedObject<EventInfoService>;

  beforeEach(async () => {
    mockAuthService = {
      userIsAdmin: vi.fn().mockName('AuthenticationService.userIsAdmin'),
      userIsSuperAdmin: vi
        .fn()
        .mockName('AuthenticationService.userIsSuperAdmin'),
      user$: of(null),
    } as unknown as MockedObject<AuthenticationService>;
    mockAuthService.userIsAdmin.mockReturnValue(of(false));
    mockAuthService.userIsSuperAdmin.mockReturnValue(of(false));

    const mockEventInfo: EventInfoWithId = {
      id: 'test-id',
      slug: 'test-slug',
      name: 'Test Event',
      coordinatorName: 'Test Coordinator',
      coordinatorCallsign: 'TEST',
      eventCallsign: 'W1AW/0',
      admins: [],
      startTime: Timestamp.now(),
      endTime: Timestamp.now(),
      timeZoneId: 'America/Denver',
    };

    mockEventInfoService = {
      getEventBySlug: vi.fn().mockName('EventInfoService.getEventBySlug'),
      getAllEvents: vi.fn().mockName('EventInfoService.getAllEvents'),
    } as unknown as MockedObject<EventInfoService>;
    mockEventInfoService.getEventBySlug.mockReturnValue(of(mockEventInfo));
    mockEventInfoService.getAllEvents.mockReturnValue(of([mockEventInfo]));

    await TestBed.configureTestingModule({
      imports: [RouterTestingModule, AppComponent],
      providers: [
        { provide: AuthenticationService, useValue: mockAuthService },
        { provide: EventInfoService, useValue: mockEventInfoService },
      ],
    }).compileComponents();
  });

  describe('sidebar event groups', () => {
    const now = Date.parse('2026-12-01T17:37:00Z');
    const makeEvent = (
      id: string,
      start: number,
      end: number,
    ): EventInfoWithId => ({
      id,
      slug: id,
      name: id,
      coordinatorName: 'Chris',
      coordinatorCallsign: 'K0SWE',
      eventCallsign: 'W1AW/0',
      admins: [],
      startTime: Timestamp.fromMillis(start),
      endTime: Timestamp.fromMillis(end),
      timeZoneId: 'America/Denver',
    });
    const past = makeEvent('past', now - 4000, now - 2000);
    const current = makeEvent('current', now - 1000, now + 1000);
    const future = makeEvent('future', now + 2000, now + 4000);

    beforeEach(() => {
      vi.spyOn(Date, 'now').mockReturnValue(now);
      localStorage.removeItem('w1aw_last_event_id');
    });
    afterEach(() => vi.restoreAllMocks());

    it('renders current/future events before past events with a non-option divider', async () => {
      mockEventInfoService.getAllEvents.mockReturnValue(
        of([past, current, future]),
      );
      const fixture = TestBed.createComponent(AppComponent);
      fixture.detectChanges();
      const select = fixture.debugElement.query(By.directive(MatSelect))
        .componentInstance as MatSelect;
      select.open();
      fixture.detectChanges();
      await fixture.whenStable();
      const panel = select.panel.nativeElement as HTMLElement;
      expect(
        Array.from(panel.querySelectorAll('mat-option')).map((option) =>
          option.textContent?.trim(),
        ),
      ).toEqual(['current', 'future', 'past']);
      const children = Array.from(panel.children);
      const divider = panel.querySelector('.event-groups-divider')!;
      expect(children.indexOf(divider)).toBe(2);
      expect(divider.getAttribute('role')).not.toBe('option');
      expect(divider.hasAttribute('tabindex')).toBe(false);
      expect(select.options.length).toBe(3);
      expect(select.options.get(0)?.value).toBe(current);
      expect(fixture.componentInstance.selectedEvent$.value).toBe(current);
      // Past events remain selectable, using the existing selection path.
      select.options.get(2)!.select(true);
      fixture.detectChanges();
      expect(fixture.componentInstance.selectedEvent$.value).toBe(past);
    });

    it.each([[past], [current, future], []])(
      'omits the divider with only one group or no events: %o',
      async (...events) => {
        mockEventInfoService.getAllEvents.mockReturnValue(
          of(events as EventInfoWithId[]),
        );
        const fixture = TestBed.createComponent(AppComponent);
        fixture.detectChanges();
        const select = fixture.debugElement.query(By.directive(MatSelect))
          .componentInstance as MatSelect;
        select.open();
        fixture.detectChanges();
        await fixture.whenStable();
        expect(document.querySelector('.event-groups-divider')).toBeNull();
      },
    );

    it('keeps an event current at its inclusive end and refreshes when reopening', async () => {
      const endingNow = makeEvent('ending-now', now - 1000, now);
      mockEventInfoService.getAllEvents.mockReturnValue(
        of([endingNow, future]),
      );
      const fixture = TestBed.createComponent(AppComponent);
      fixture.detectChanges();
      expect(fixture.componentInstance.eventGroups().upcoming).toEqual([
        endingNow,
        future,
      ]);
      vi.mocked(Date.now).mockReturnValue(now + 1);
      const select = fixture.debugElement.query(By.directive(MatSelect))
        .componentInstance as MatSelect;
      select.open();
      fixture.detectChanges();
      await fixture.whenStable();
      expect(fixture.componentInstance.eventGroups().past).toEqual([endingNow]);
      expect(fixture.componentInstance.eventGroups().upcoming).toEqual([
        future,
      ]);
    });
  });

  it('should create the web', () => {
    const fixture = TestBed.createComponent(AppComponent);
    const app = fixture.componentInstance;
    expect(app).toBeTruthy();
  });

  it('hides event creation from non-super-admin users', () => {
    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    expect(
      fixture.nativeElement.querySelector('[routerLink="/create-event"]'),
    ).toBeNull();
  });

  it('shows event creation to the super-admin', () => {
    mockAuthService.userIsSuperAdmin.mockReturnValue(of(true));
    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    expect(
      fixture.nativeElement.querySelector('[routerLink="/create-event"]'),
    ).not.toBeNull();
  });

  it('should load all events on initialization', () => {
    const fixture = TestBed.createComponent(AppComponent);
    const app = fixture.componentInstance;
    fixture.detectChanges();

    expect(mockEventInfoService.getAllEvents).toHaveBeenCalled();
    expect(app.events$.value.length).toBe(1);
  });

  it('should set current event as default when available', async () => {
    const now = Date.now();
    const pastEvent: EventInfoWithId = {
      id: 'past-event-id',
      slug: 'past-event-slug',
      name: 'Past Event',
      coordinatorName: 'Test Coordinator',
      coordinatorCallsign: 'TEST',
      eventCallsign: 'W1AW/0',
      admins: [],
      startTime: Timestamp.fromMillis(now - 172800000), // 2 days ago
      endTime: Timestamp.fromMillis(now - 86400000), // 1 day ago
      timeZoneId: 'America/Denver',
    };

    const currentEvent: EventInfoWithId = {
      id: 'current-event-id',
      slug: 'current-event-slug',
      name: 'Current Event',
      coordinatorName: 'Test Coordinator',
      coordinatorCallsign: 'TEST',
      eventCallsign: 'W1AW/0',
      admins: [],
      startTime: Timestamp.fromMillis(now - 86400000), // 1 day ago
      endTime: Timestamp.fromMillis(now + 86400000), // 1 day from now
      timeZoneId: 'America/Denver',
    };

    mockEventInfoService.getAllEvents.mockReturnValue(
      of([pastEvent, currentEvent]),
    );

    const fixture = TestBed.createComponent(AppComponent);
    const app = fixture.componentInstance;
    fixture.detectChanges();

    expect(app.selectedEvent$.value?.slug).toBe('current-event-slug');
  });

  it('should set next future event as default when no current event', async () => {
    const now = Date.now();
    const pastEvent: EventInfoWithId = {
      id: 'past-event-id',
      slug: 'past-event-slug',
      name: 'Past Event',
      coordinatorName: 'Test Coordinator',
      coordinatorCallsign: 'TEST',
      eventCallsign: 'W1AW/0',
      admins: [],
      startTime: Timestamp.fromMillis(now - 172800000), // 2 days ago
      endTime: Timestamp.fromMillis(now - 86400000), // 1 day ago
      timeZoneId: 'America/Denver',
    };

    const futureEvent: EventInfoWithId = {
      id: 'future-event-id',
      slug: 'future-event-slug',
      name: 'Future Event',
      coordinatorName: 'Test Coordinator',
      coordinatorCallsign: 'TEST',
      eventCallsign: 'W1AW/0',
      admins: [],
      startTime: Timestamp.fromMillis(now + 86400000), // 1 day from now
      endTime: Timestamp.fromMillis(now + 172800000), // 2 days from now
      timeZoneId: 'America/Denver',
    };

    mockEventInfoService.getAllEvents.mockReturnValue(
      of([pastEvent, futureEvent]),
    );

    const fixture = TestBed.createComponent(AppComponent);
    const app = fixture.componentInstance;
    fixture.detectChanges();

    expect(app.selectedEvent$.value?.slug).toBe('future-event-slug');
  });

  it('should set last event as default when all events are in the past', async () => {
    const now = Date.now();
    const olderPastEvent: EventInfoWithId = {
      id: 'older-past-event-id',
      slug: 'older-past-event-slug',
      name: 'Older Past Event',
      coordinatorName: 'Test Coordinator',
      coordinatorCallsign: 'TEST',
      eventCallsign: 'W1AW/0',
      admins: [],
      startTime: Timestamp.fromMillis(now - 259200000), // 3 days ago
      endTime: Timestamp.fromMillis(now - 172800000), // 2 days ago
      timeZoneId: 'America/Denver',
    };

    const recentPastEvent: EventInfoWithId = {
      id: 'recent-past-event-id',
      slug: 'recent-past-event-slug',
      name: 'Recent Past Event',
      coordinatorName: 'Test Coordinator',
      coordinatorCallsign: 'TEST',
      eventCallsign: 'W1AW/0',
      admins: [],
      startTime: Timestamp.fromMillis(now - 172800000), // 2 days ago
      endTime: Timestamp.fromMillis(now - 86400000), // 1 day ago
      timeZoneId: 'America/Denver',
    };

    mockEventInfoService.getAllEvents.mockReturnValue(
      of([olderPastEvent, recentPastEvent]),
    );

    const fixture = TestBed.createComponent(AppComponent);
    const app = fixture.componentInstance;
    fixture.detectChanges();

    expect(app.selectedEvent$.value?.slug).toBe('recent-past-event-slug');
  });

  it('should change selected event when onEventChange is called', () => {
    const newEvent: EventInfoWithId = {
      id: 'new-id',
      slug: 'new-slug',
      name: 'New Event',
      coordinatorName: 'New Coordinator',
      coordinatorCallsign: 'NEW',
      eventCallsign: 'N0SZ',
      admins: [],
      startTime: Timestamp.now(),
      endTime: Timestamp.now(),
      timeZoneId: 'America/Denver',
    };

    const fixture = TestBed.createComponent(AppComponent);
    const app = fixture.componentInstance;
    fixture.detectChanges();

    app.onEventChange(newEvent);

    expect(app.selectedEvent$.value).toEqual(newEvent);
  });

  it('should navigate to schedule page when switching events on schedule page', () => {
    const fixture = TestBed.createComponent(AppComponent);
    const app = fixture.componentInstance;
    const router = TestBed.inject(Router);
    vi.spyOn(router, 'navigate').mockResolvedValue(true);

    // Simulate being on schedule page
    vi.spyOn(router, 'url', 'get').mockReturnValue('/events/old-slug/schedule');

    const newEvent: EventInfoWithId = {
      id: 'new-id',
      slug: 'new-slug',
      name: 'New Event',
      eventCallsign: 'N0SZ',
      coordinatorName: 'New Coordinator',
      coordinatorCallsign: 'NEW',
      admins: [],
      startTime: Timestamp.now(),
      endTime: Timestamp.now(),
      timeZoneId: 'America/Denver',
    };

    app.onEventChange(newEvent);

    expect(router.navigate).toHaveBeenCalledWith([
      '/events',
      'new-slug',
      'schedule',
    ]);
  });

  it('should navigate to agenda page when switching events on agenda page', () => {
    const fixture = TestBed.createComponent(AppComponent);
    const app = fixture.componentInstance;
    const router = TestBed.inject(Router);
    vi.spyOn(router, 'navigate').mockResolvedValue(true);

    // Simulate being on agenda page
    vi.spyOn(router, 'url', 'get').mockReturnValue('/events/old-slug/agenda');

    const newEvent: EventInfoWithId = {
      id: 'new-id',
      slug: 'new-slug',
      name: 'New Event',
      eventCallsign: 'N0SZ',
      coordinatorName: 'New Coordinator',
      coordinatorCallsign: 'NEW',
      admins: [],
      startTime: Timestamp.now(),
      endTime: Timestamp.now(),
      timeZoneId: 'America/Denver',
    };

    app.onEventChange(newEvent);

    expect(router.navigate).toHaveBeenCalledWith([
      '/events',
      'new-slug',
      'agenda',
    ]);
  });

  it('should navigate to approvals page when switching events on approvals page if user is admin', async () => {
    mockAuthService.userIsAdmin.mockReturnValue(of(true));

    const fixture = TestBed.createComponent(AppComponent);
    const app = fixture.componentInstance;
    const router = TestBed.inject(Router);
    vi.spyOn(router, 'navigate').mockResolvedValue(true);

    // Simulate being on approvals page
    vi.spyOn(router, 'url', 'get').mockReturnValue(
      '/events/old-slug/approvals',
    );

    const newEvent: EventInfoWithId = {
      id: 'new-id',
      slug: 'new-slug',
      name: 'New Event',
      eventCallsign: 'N0SZ',
      coordinatorName: 'New Coordinator',
      coordinatorCallsign: 'NEW',
      admins: [],
      startTime: Timestamp.now(),
      endTime: Timestamp.now(),
      timeZoneId: 'America/Denver',
    };

    app.onEventChange(newEvent);

    expect(mockAuthService.userIsAdmin).toHaveBeenCalledWith('new-id');
    expect(router.navigate).toHaveBeenCalledWith([
      '/events',
      'new-slug',
      'approvals',
    ]);
  });

  it('should navigate to schedule page when switching events on approvals page if user is not admin', async () => {
    mockAuthService.userIsAdmin.mockReturnValue(of(false));

    const fixture = TestBed.createComponent(AppComponent);
    const app = fixture.componentInstance;
    const router = TestBed.inject(Router);
    vi.spyOn(router, 'navigate').mockResolvedValue(true);

    // Simulate being on approvals page
    vi.spyOn(router, 'url', 'get').mockReturnValue(
      '/events/old-slug/approvals',
    );

    const newEvent: EventInfoWithId = {
      id: 'new-id',
      slug: 'new-slug',
      name: 'New Event',
      eventCallsign: 'N0SZ',
      coordinatorName: 'New Coordinator',
      coordinatorCallsign: 'NEW',
      admins: [],
      startTime: Timestamp.now(),
      endTime: Timestamp.now(),
      timeZoneId: 'America/Denver',
    };

    app.onEventChange(newEvent);

    expect(mockAuthService.userIsAdmin).toHaveBeenCalledWith('new-id');
    expect(router.navigate).toHaveBeenCalledWith([
      '/events',
      'new-slug',
      'schedule',
    ]);
  });

  it('should receive events sorted chronologically from service', async () => {
    // Create events with different start times
    const now = Date.now();
    const event1: EventInfoWithId = {
      id: 'event-1',
      slug: 'event-1-slug',
      name: 'First Event',
      eventCallsign: 'N0SZ',
      coordinatorName: 'Coordinator 1',
      coordinatorCallsign: 'CALL1',
      admins: [],
      startTime: Timestamp.fromMillis(now),
      endTime: Timestamp.fromMillis(now + 86400000),
      timeZoneId: 'America/Denver',
    };

    const event2: EventInfoWithId = {
      id: 'event-2',
      slug: 'event-2-slug',
      name: 'Second Event',
      eventCallsign: 'W0TX',
      coordinatorName: 'Coordinator 2',
      coordinatorCallsign: 'CALL2',
      admins: [],
      startTime: Timestamp.fromMillis(now + 172800000), // 2 days later
      endTime: Timestamp.fromMillis(now + 259200000),
      timeZoneId: 'America/Denver',
    };

    // Return events already sorted by startTime (as getAllEvents should do)
    mockEventInfoService.getAllEvents.mockReturnValue(of([event1, event2]));

    const fixture = TestBed.createComponent(AppComponent);
    const app = fixture.componentInstance;
    fixture.detectChanges();

    const events = app.events$.value;
    expect(events.length).toBe(2);
    // Verify events are in chronological order
    expect(events[0].startTime.toMillis()).toBeLessThan(
      events[1].startTime.toMillis(),
    );
  });

  it('should update selected event based on route slug when different from current', async () => {
    const now = Date.now();
    const event1: EventInfoWithId = {
      id: 'event-1',
      slug: 'event-1-slug',
      name: 'First Event',
      eventCallsign: 'N0SZ',
      coordinatorName: 'Coordinator 1',
      coordinatorCallsign: 'CALL1',
      admins: [],
      startTime: Timestamp.fromMillis(now),
      endTime: Timestamp.fromMillis(now + 86400000),
      timeZoneId: 'America/Denver',
    };

    const event2: EventInfoWithId = {
      id: 'event-2',
      slug: 'event-2-slug',
      name: 'Second Event',
      eventCallsign: 'N0SZ',
      coordinatorName: 'Coordinator 2',
      coordinatorCallsign: 'CALL2',
      admins: [],
      startTime: Timestamp.fromMillis(now + 172800000),
      endTime: Timestamp.fromMillis(now + 259200000),
      timeZoneId: 'America/Denver',
    };

    // Set up service mocks
    mockEventInfoService.getAllEvents.mockReturnValue(of([event1, event2]));
    mockEventInfoService.getEventBySlug.mockImplementation((slug: string) => {
      if (slug === 'event-2-slug') {
        return of(event2);
      }
      return of(event1);
    });

    const fixture = TestBed.createComponent(AppComponent);
    const app = fixture.componentInstance;
    fixture.detectChanges();

    // Initially, selectedEvent$ should be event1 (default from getAllEvents)
    expect(app.selectedEvent$.value?.id).toBe('event-1');

    // Simulate navigation by calling onEventChange
    // This will navigate to event-2's route and trigger the router subscription
    app.onEventChange(event2);

    // The router subscription should have updated selectedEvent$ to event2
    expect(app.selectedEvent$.value?.id).toBe('event-2');
    expect(app.selectedEvent$.value?.slug).toBe('event-2-slug');
  });
});
