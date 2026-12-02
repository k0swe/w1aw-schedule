import * as assert from 'assert';
import * as admin from 'firebase-admin';
import { HttpsError } from 'firebase-functions/v2/https';
import {
  BAND_MODE_PAIR,
  CreateEventInput,
  SUPER_ADMIN_ID,
  UNIQUE_BAND_AND_MODE,
} from 'w1aw-schedule-shared';

import { createEvent, parseEventInput } from '../src/createEvent';

const validInput = (): CreateEventInput => ({
  name: ' New Event ',
  slug: 'create-event-test',
  coordinatorName: ' Chris ',
  coordinatorCallsign: 'k0swe',
  eventCallsign: 'w1aw/0',
  admins: ['another-admin', 'another-admin', SUPER_ADMIN_ID],
  startTime: Date.parse('2027-05-27T00:00:00Z'),
  endTime: Date.parse('2027-06-03T00:00:00Z'),
  timeZoneId: 'America/Denver',
});

const hasCode = (code: string) => (error: unknown) =>
  error instanceof HttpsError && error.code === code;

function invoke(data: unknown, uid?: string) {
  return createEvent.run({
    data,
    ...(uid ? { auth: { uid, token: {} } } : {}),
  } as Parameters<typeof createEvent.run>[0]);
}

describe('createEvent validation and authorization', () => {
  it('normalizes text, callsigns, admins, and timestamps', () => {
    const event = parseEventInput({
      ...validInput(),
      rerunStartedAt: 'ignored',
    });
    assert.equal(event.name, 'New Event');
    assert.equal(event.coordinatorName, 'Chris');
    assert.equal(event.coordinatorCallsign, 'K0SWE');
    assert.equal(event.eventCallsign, 'W1AW/0');
    assert.deepEqual(event.admins, [SUPER_ADMIN_ID, 'another-admin']);
    assert.equal(event.startTime.toMillis(), validInput().startTime);
    assert.equal(event.googleCalendarId, undefined);
    assert.equal(event.rerunStartedAt, undefined);
    assert.ok(!('reservationPolicy' in event));
  });

  it('stores the end boundary minus exactly one second as an inclusive end', () => {
    const input = validInput();
    const event = parseEventInput(input);
    assert.equal(event.startTime.toMillis(), input.startTime);
    assert.equal(event.endTime.toMillis(), input.endTime - 1000);
    assert.equal(
      event.endTime.toDate().toISOString(),
      '2027-06-02T23:59:59.000Z',
    );
  });

  it('accepts a single two-hour shift and stores its inclusive end', () => {
    const input = validInput();
    input.endTime = input.startTime + 7200000;
    assert.equal(
      parseEventInput(input).endTime.toMillis(),
      input.startTime + 7199000,
    );
  });

  it('preserves an optional calendar ID', () => {
    assert.equal(
      parseEventInput({
        ...validInput(),
        googleCalendarId: ' calendar@example.com ',
      }).googleCalendarId,
      'calendar@example.com',
    );
  });

  for (const reservationPolicy of [BAND_MODE_PAIR, UNIQUE_BAND_AND_MODE]) {
    it(`accepts explicit reservation policy ${reservationPolicy}`, () => {
      assert.equal(
        parseEventInput({ ...validInput(), reservationPolicy })
          .reservationPolicy,
        reservationPolicy,
      );
    });
  }

  const invalidCases: Array<[string, unknown]> = [
    ['missing payload', null],
    ['array payload', []],
    ['blank name', { name: ' ' }],
    ['long name', { name: 'a'.repeat(201) }],
    ['blank coordinator', { coordinatorName: '' }],
    ['missing callsign', { eventCallsign: null }],
    ['uppercase slug', { slug: 'New-Event' }],
    ['path slug', { slug: '../test' }],
    ['double hyphen', { slug: 'new--event' }],
    ['invalid timezone', { timeZoneId: 'Not/A_Timezone' }],
    ['non-number time', { startTime: '2027-01-01' }],
    ['non-finite time', { startTime: NaN }],
    ['sub-minute time', { startTime: validInput().startTime + 1 }],
    [
      'odd-hour start',
      {
        startTime: validInput().startTime + 3600000,
        endTime: validInput().endTime + 3600000,
      },
    ],
    [
      'half-hour start',
      {
        startTime: validInput().startTime + 1800000,
        endTime: validInput().endTime + 1800000,
      },
    ],
    ['out-of-range date', { startTime: 9e15 }],
    ['reversed dates', { endTime: validInput().startTime - 7200000 }],
    ['equal dates', { endTime: validInput().startTime }],
    ['partial shift', { endTime: validInput().startTime + 3600000 }],
    ['already inclusive end input', { endTime: validInput().endTime - 1000 }],
    ['non-array admins', { admins: 'user' }],
    ['invalid admin', { admins: [null] }],
    ['blank admin', { admins: [' '] }],
    ['too many admins', { admins: Array(101).fill('user') }],
    ['unknown reservation policy', { reservationPolicy: 'future-policy' }],
    ['null reservation policy', { reservationPolicy: null }],
    ['blank reservation policy', { reservationPolicy: '' }],
    ['non-string reservation policy', { reservationPolicy: false }],
  ];
  for (const [label, patch] of invalidCases) {
    it(`rejects ${label}`, () => {
      const input =
        patch && !Array.isArray(patch)
          ? { ...validInput(), ...(patch as object) }
          : patch;
      assert.throws(() => parseEventInput(input), hasCode('invalid-argument'));
    });
  }

  it('rejects unauthenticated callers before processing data', async () => {
    await assert.rejects(() => invoke(null), hasCode('unauthenticated'));
  });

  it('rejects normal users and event admins', async () => {
    for (const uid of ['normal-user', 'another-admin']) {
      await assert.rejects(
        () => invoke(validInput(), uid),
        hasCode('permission-denied'),
      );
    }
  });
});

describe('createEvent Firestore integration', function () {
  this.timeout(15000);
  const ids = ['create-event-test', 'legacy-create-test'];
  before(() => {
    if (!process.env.FIRESTORE_EMULATOR_HOST) {
      throw new Error('Firestore emulator is required for integration tests.');
    }
    if (!admin.apps.length) admin.initializeApp({ projectId: 'w1aw-test' });
  });
  beforeEach(async () => {
    for (const id of ids)
      await admin.firestore().collection('events').doc(id).delete();
  });
  afterEach(async () => {
    for (const id of ids)
      await admin.firestore().collection('events').doc(id).delete();
  });

  it('creates a fully populated event without generating shifts', async () => {
    const result = await invoke(validInput(), SUPER_ADMIN_ID);
    assert.deepEqual(result, { eventId: ids[0], slug: ids[0] });
    const ref = admin.firestore().collection('events').doc(ids[0]);
    const data = (await ref.get()).data()!;
    assert.equal(data.slug, ids[0]);
    assert.equal(data.startTime.toMillis(), validInput().startTime);
    assert.equal(data.endTime.toMillis(), validInput().endTime - 1000);
    assert.equal(
      data.endTime.toDate().toISOString(),
      '2027-06-02T23:59:59.000Z',
    );
    assert.deepEqual(data.admins, [SUPER_ADMIN_ID, 'another-admin']);
    assert.ok(!('reservationPolicy' in data));
    assert.equal((await ref.collection('shifts').get()).size, 0);
  });

  it('stores the opted-in policy without opening reservations', async () => {
    await invoke(
      { ...validInput(), reservationPolicy: UNIQUE_BAND_AND_MODE },
      SUPER_ADMIN_ID,
    );
    const ref = admin.firestore().collection('events').doc(ids[0]);
    assert.equal(
      (await ref.get()).get('reservationPolicy'),
      UNIQUE_BAND_AND_MODE,
    );
    assert.ok((await ref.collection('reservationSlots').get()).empty);
    assert.ok((await ref.collection('shifts').get()).empty);
  });

  it('rejects a duplicate without overwriting the existing event', async () => {
    await invoke(validInput(), SUPER_ADMIN_ID);
    await assert.rejects(
      () => invoke({ ...validInput(), name: 'Overwrite' }, SUPER_ADMIN_ID),
      hasCode('already-exists'),
    );
    assert.equal(
      (await admin.firestore().collection('events').doc(ids[0]).get()).data()
        ?.name,
      'New Event',
    );
  });

  it('rejects a slug used by a legacy event with a different document ID', async () => {
    await admin
      .firestore()
      .collection('events')
      .doc(ids[1])
      .set({ slug: ids[0] });
    await assert.rejects(
      () => invoke(validInput(), SUPER_ADMIN_ID),
      hasCode('already-exists'),
    );
    assert.equal(
      (await admin.firestore().collection('events').doc(ids[0]).get()).exists,
      false,
    );
  });

  it('allows exactly one of two concurrent requests for the same slug', async () => {
    const results = await Promise.allSettled([
      invoke(validInput(), SUPER_ADMIN_ID),
      invoke(validInput(), SUPER_ADMIN_ID),
    ]);
    assert.equal(
      results.filter((result) => result.status === 'fulfilled').length,
      1,
    );
    const rejected = results.find(
      (result) => result.status === 'rejected',
    ) as PromiseRejectedResult;
    assert.ok(hasCode('already-exists')(rejected.reason));
  });
});
