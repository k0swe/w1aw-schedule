import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { UNIQUE_BAND_AND_MODE } from 'w1aw-schedule-shared';

import { CreateEventComponent } from './create-event.component';
import { CreateEventService } from './create-event.service';

const validForm = {
  name: 'Test Event',
  slug: 'test-event',
  coordinatorName: 'Chris',
  coordinatorCallsign: 'K0SWE',
  eventCallsign: 'W1AW/0',
  startTime: '2027-05-27T00:00',
  endTime: '2027-06-03T00:00',
  timeZoneId: 'America/Denver',
  admins: 'admin-one, admin-two\nadmin-three',
  googleCalendarId: '',
};

describe('CreateEventComponent', () => {
  let component: CreateEventComponent;
  let fixture: ComponentFixture<CreateEventComponent>;
  const createEvent = vi.fn();
  const navigate = vi.fn();

  beforeEach(async () => {
    createEvent
      .mockReset()
      .mockResolvedValue({ eventId: 'test-event', slug: 'test-event' });
    navigate.mockReset().mockResolvedValue(true);
    await TestBed.configureTestingModule({
      imports: [CreateEventComponent],
      providers: [
        { provide: CreateEventService, useValue: { createEvent } },
        { provide: Router, useValue: { navigate } },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(CreateEventComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('renders required inputs and explicit UTC labels', () => {
    expect(fixture.nativeElement.textContent).toContain('Start time (UTC)');
    expect(fixture.nativeElement.textContent).toContain(
      'End time boundary (UTC)',
    );
    expect(
      fixture.nativeElement.querySelectorAll('input[required]').length,
    ).toBe(8);
  });

  it('offers opt-in at creation and saves it when selected', async () => {
    component.form.patchValue(validForm);
    const selector: HTMLSelectElement = fixture.nativeElement.querySelector(
      'select[formControlName=reservationPolicy]',
    );
    expect(selector.value).toBe('');
    expect(selector.selectedOptions[0].textContent).toContain('(default)');
    selector.value = UNIQUE_BAND_AND_MODE;
    selector.dispatchEvent(new Event('change'));
    await component.createEvent();
    expect(createEvent).toHaveBeenCalledWith(
      expect.objectContaining({ reservationPolicy: UNIQUE_BAND_AND_MODE }),
    );
  });

  it('explains inclusive end storage', () => {
    expect(fixture.nativeElement.textContent).toContain(
      'saved one second before',
    );
  });

  it('does not submit an invalid form', async () => {
    await component.createEvent();
    expect(createEvent).not.toHaveBeenCalled();
    expect(component.error()).toContain('required');
  });

  it('sends UTC timestamps and parsed admin UIDs to the backend', async () => {
    component.form.patchValue(validForm);
    await component.createEvent();
    expect(createEvent).toHaveBeenCalledWith({
      ...validForm,
      startTime: Date.parse('2027-05-27T00:00:00Z'),
      endTime: Date.parse('2027-06-03T00:00:00Z'),
      admins: ['admin-one', 'admin-two', 'admin-three'],
    });
    expect(component.createdEvent()?.eventId).toBe('test-event');
    expect(component.form.disabled).toBe(true);
    expect(navigate).not.toHaveBeenCalled();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain(
      'Event created successfully',
    );
    component.initializeShifts();
    expect(navigate).toHaveBeenCalledWith(['/init-shifts'], {
      queryParams: { eventId: 'test-event' },
    });
  });

  it.each([
    { startTime: '2027-05-27T01:00', endTime: '2027-06-03T01:00' },
    { startTime: '2027-05-27T00:30', endTime: '2027-06-03T00:30' },
    { endTime: '2027-05-26T00:00' },
    { endTime: '2027-05-27T01:00' },
    { timeZoneId: 'Invalid/Timezone' },
    { slug: 'Invalid Slug' },
  ])('rejects invalid date, timezone, or slug values: %o', async (patch) => {
    component.form.patchValue({ ...validForm, ...patch });
    await component.createEvent();
    expect(createEvent).not.toHaveBeenCalled();
    expect(component.error()).toBeTruthy();
  });

  it('shows backend duplicate errors and keeps the form editable', async () => {
    createEvent.mockRejectedValue(
      new Error('An event with this slug already exists.'),
    );
    component.form.patchValue(validForm);
    await component.createEvent();
    expect(component.error()).toContain('already exists');
    expect(component.saving()).toBe(false);
    expect(component.form.enabled).toBe(true);
    expect(component.createdEvent()).toBeNull();
  });

  it('prevents duplicate submissions while pending and after success', async () => {
    let resolve!: (value: { eventId: string; slug: string }) => void;
    createEvent.mockReturnValue(
      new Promise((done) => {
        resolve = done;
      }),
    );
    component.form.patchValue(validForm);
    const pending = component.createEvent();
    expect(component.saving()).toBe(true);
    await component.createEvent();
    expect(createEvent).toHaveBeenCalledTimes(1);
    resolve({ eventId: 'test-event', slug: 'test-event' });
    await pending;
    await component.createEvent();
    expect(createEvent).toHaveBeenCalledTimes(1);
  });
});
