import * as assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { getAuth } from 'firebase-admin/auth';
import { FieldValue, Timestamp, getFirestore } from 'firebase-admin/firestore';
import { HttpsError } from 'firebase-functions/v2/https';
import {
  ReservationBatchResult,
  ReservationRequest,
  shiftId,
  TWO_HOURS_IN_MS,
  UNIQUE_BAND_AND_MODE,
} from 'w1aw-schedule-shared';

import { mutateReservation } from '../src/mutateReservation';
import { initializeTestApp } from './helpers';

const alice = 'reservation-test-alice';
const ben = 'reservation-test-ben';
const casey = 'reservation-test-casey';
const dana = 'reservation-test-dana';
const eventAdmin = 'reservation-test-admin';
const authOnlyOperator = 'reservation-test-auth-only';
const unknownOperator = 'reservation-test-unknown';
const start = Date.UTC(2099, 0, 1);
const second = start + TWO_HOURS_IN_MS;
const inclusiveEnd = second + TWO_HOURS_IN_MS - 1000;

function invoke(data: unknown, uid?: string) {
  return mutateReservation.run({
    data,
    ...(uid ? { auth: { uid, token: {} } } : {}),
  } as Parameters<typeof mutateReservation.run>[0]);
}

const hasError = (code: string, message?: RegExp) => (error: unknown) =>
  error instanceof HttpsError &&
  error.code === code &&
  (message === undefined || message.test(error.message));

function cell(band: string, mode: string, millis = start) {
  return {
    time: Timestamp.fromMillis(millis),
    band,
    mode,
    reservedBy: null,
    reservedDetails: null,
  };
}

describe('mutateReservation authentication and request validation', () => {
  it('rejects unauthenticated calls before parsing', async () => {
    await assert.rejects(() => invoke(null), hasError('unauthenticated'));
  });

  it('rejects invalid IDs, verbs, versions and self-service target spoofing', async () => {
    const request = {
      eventId: 'event',
      shiftId: 'shift',
      action: 'reserve',
      expectedVersion: null,
    };
    for (const patch of [
      { eventId: 'events/other' },
      { shiftId: '../other' },
      { action: 'update' },
      { expectedVersion: undefined },
      { expectedVersion: 0 },
      { targetUid: ben },
      { action: 'cancel', targetUid: ben },
      { action: 'clear', targetUid: ben },
      { action: 'assign' },
    ]) {
      await assert.rejects(
        () => invoke({ ...request, ...patch }, alice),
        hasError('invalid-argument'),
      );
    }
  });
});

describe('mutateReservation emulator integration', function () {
  this.timeout(30000);
  let db: FirebaseFirestore.Firestore;
  let event: FirebaseFirestore.DocumentReference;
  const testEvents: FirebaseFirestore.DocumentReference[] = [];
  const profiles: Array<[string, string]> = [
    [alice, 'W0AAA'],
    [ben, 'W0BBB'],
    [casey, 'W0CCC'],
    [dana, 'W0DDD'],
  ];

  async function seedEvent(
    shifts: ReturnType<typeof cell>[],
    startTime = start,
    endTime = inclusiveEnd,
  ) {
    const ref = db.collection('events').doc(`reservation-test-${randomUUID()}`);
    testEvents.push(ref);
    const batch = db.batch();
    batch.set(ref, {
      reservationPolicy: UNIQUE_BAND_AND_MODE,
      admins: [eventAdmin],
      startTime: Timestamp.fromMillis(startTime),
      endTime: Timestamp.fromMillis(endTime),
    });
    for (const millis of new Set(
      shifts.map((shift) => shift.time.toMillis()),
    )) {
      batch.set(ref.collection('reservationSlots').doc(`${millis}`), {
        entries: {},
      });
    }
    for (const shift of shifts) {
      batch.set(ref.collection('shifts').doc(shiftId(shift)), shift);
    }
    for (const [uid] of profiles) {
      batch.set(ref.collection('approvals').doc(uid), {
        status: 'Approved',
        multiShift: uid === ben,
        adminNotes: 'Private approval notes',
      });
    }
    await batch.commit();
    return ref;
  }

  const shiftRef = (shift: ReturnType<typeof cell>, ref = event) =>
    ref.collection('shifts').doc(shiftId(shift));

  const slotRef = (millis = start, ref = event) =>
    ref.collection('reservationSlots').doc(`${millis}`);

  const request = (
    uid: string,
    shift: ReturnType<typeof cell>,
    action: ReservationRequest['action'] = 'reserve',
    expectedVersion: string | null = null,
    targetUid?: string,
    ref = event,
  ) =>
    invoke(
      {
        eventId: ref.id,
        shiftId: shiftId(shift),
        action,
        expectedVersion,
        ...(targetUid !== undefined ? { targetUid } : {}),
      },
      uid,
    ).then((result) => {
      assert.ok('reservationVersion' in result);
      return result;
    });

  before(async () => {
    if (
      !process.env.FIRESTORE_EMULATOR_HOST ||
      !process.env.FIREBASE_AUTH_EMULATOR_HOST
    ) {
      throw new Error('Firestore and Auth emulators are required.');
    }
    initializeTestApp();
    db = getFirestore();
    await getAuth().createUser({ uid: authOnlyOperator });
    const batch = db.batch();
    for (const [uid, callsign] of profiles) {
      batch.set(db.collection('users').doc(uid), {
        callsign,
        email: `${callsign}@example.test`,
        name: 'Private profile details',
        multiShift: true, // Event approval, not this field, is authoritative.
      });
    }
    await batch.commit();
  });

  afterEach(async () => {
    await Promise.all(
      testEvents.splice(0).map((ref) => db.recursiveDelete(ref)),
    );
  });

  after(async () => {
    if (!db) return;
    await Promise.all(
      profiles.map(([uid]) => db.collection('users').doc(uid).delete()),
    );
    await getAuth().deleteUser(authOnlyOperator);
  });

  const edit = (
    shift: ReturnType<typeof cell>,
    action: ReservationRequest['action'],
    expectedVersion: string | null,
  ) => ({
    shiftId: shiftId(shift),
    action,
    expectedVersion,
  });

  function batch(uid: string, changes: ReturnType<typeof edit>[]) {
    return invoke(
      { eventId: event.id, changes },
      uid,
    ) as Promise<ReservationBatchResult>;
  }

  it('moves a single-shift operator atomically and preserves the source on conflict', async () => {
    const source = cell('20', 'phone');
    const destination = cell('40', 'phone');
    const blocker = cell('40', 'cw');
    event = await seedEvent([source, destination, blocker]);
    const first = await request(alice, source);
    const other = await request(ben, blocker);
    const changes = [
      edit(destination, 'reserve', null),
      edit(source, 'cancel', first.reservationVersion),
    ];
    await assert.rejects(
      () => batch(alice, changes),
      hasError('failed-precondition', /40 m/),
    );
    assert.equal((await shiftRef(source).get()).get('reservedBy'), alice);
    await request(ben, blocker, 'cancel', other.reservationVersion);
    const result = await batch(alice, changes);
    assert.ok(result.versions[shiftId(destination)]);
    assert.equal((await shiftRef(source).get()).get('reservedBy'), null);
    assert.equal((await shiftRef(destination).get()).get('reservedBy'), alice);
    assert.deepEqual(Object.keys((await slotRef().get()).get('entries')), [
      shiftId(destination),
    ]);
  });

  it('clears multiple bookings only for an admin and audits each target', async () => {
    const first = cell('20', 'cw');
    const second = cell('40', 'cw');
    event = await seedEvent([first, second]);
    const a = await request(ben, first);
    const b = await request(ben, second);
    const changes = [
      edit(first, 'clear', a.reservationVersion),
      edit(second, 'clear', b.reservationVersion),
    ];
    await assert.rejects(
      () => batch(ben, changes),
      hasError('permission-denied'),
    );
    await assert.rejects(
      () =>
        batch(eventAdmin, [
          changes[0],
          { ...changes[1], expectedVersion: 'stale' },
        ]),
      hasError('failed-precondition', /changed/),
    );
    assert.equal((await shiftRef(first).get()).get('reservedBy'), ben);
    assert.equal((await event.collection('reservationAudit').get()).size, 0);
    await batch(eventAdmin, changes);
    assert.equal((await shiftRef(first).get()).get('reservedBy'), null);
    assert.equal((await shiftRef(second).get()).get('reservedBy'), null);
    assert.equal((await event.collection('reservationAudit').get()).size, 2);
  });

  it('rejects duplicate and cross-slot batches without partially applying them', async () => {
    const a = cell('20', 'cw');
    const b = cell('20', 'cw', second);
    event = await seedEvent([a, b]);
    await assert.rejects(
      () => batch(ben, [edit(a, 'reserve', null), edit(a, 'reserve', null)]),
      hasError('invalid-argument'),
    );
    await assert.rejects(
      () => batch(ben, [edit(a, 'reserve', null), edit(b, 'reserve', null)]),
      hasError('invalid-argument'),
    );
    assert.equal((await shiftRef(a).get()).get('reservedBy'), null);
  });

  it('books the last complete UTC slot and copies only the callsign', async () => {
    const target = cell('20', 'phone', second);
    event = await seedEvent([target]);
    const { reservationVersion } = await request(alice, target);
    assert.ok(reservationVersion);
    assert.deepEqual((await shiftRef(target).get()).data(), {
      ...target,
      reservedBy: alice,
      reservedDetails: { callsign: 'W0AAA' },
      reservationVersion,
    });
    assert.deepEqual((await slotRef(second).get()).data(), {
      entries: {
        [shiftId(target)]: {
          band: '20',
          mode: 'phone',
          reservedBy: alice,
          callsign: 'W0AAA',
          reservationVersion,
        },
      },
    });
    assert.equal((await event.collection('reservationAudit').get()).size, 0);
  });

  for (const [label, competingCell] of [
    ['band', cell('20', 'cw')],
    ['mode', cell('40', 'phone')],
    ['exact cell', cell('20', 'phone')],
  ] as const) {
    it(`admits exactly one simultaneous booking of the same ${label}`, async () => {
      const target = cell('20', 'phone');
      const sameCell = label === 'exact cell';
      event = await seedEvent(sameCell ? [target] : [target, competingCell]);
      const outcomes = await Promise.allSettled([
        request(alice, target),
        request(ben, competingCell),
      ]);
      assert.equal(
        outcomes.filter((result) => result.status === 'fulfilled').length,
        1,
      );
      const failure = outcomes.find((result) => result.status === 'rejected');
      assert.ok(failure);
      assert.ok(
        hasError(
          sameCell ? 'already-exists' : 'failed-precondition',
          /W0(?:AAA|BBB)/,
        )(failure.reason),
      );
      const occupied = (await slotRef().get()).get('entries');
      assert.equal(Object.keys(occupied).length, 1);
      const shifts = await event.collection('shifts').get();
      assert.equal(
        shifts.docs.filter((doc) => doc.get('reservedBy')).length,
        1,
      );
      for (const doc of shifts.docs) {
        if (occupied[doc.id]) {
          assert.equal(doc.get('reservedBy'), occupied[doc.id].reservedBy);
          assert.equal(
            doc.get('reservationVersion'),
            occupied[doc.id].reservationVersion,
          );
        } else {
          assert.equal(doc.get('reservedBy'), null);
          assert.equal(doc.get('reservationVersion'), undefined);
        }
      }
    });
  }

  it('applies the event-scoped single-shift limit, but isolates slots and events', async () => {
    const first = cell('20', 'phone');
    const another = cell('40', 'cw');
    const later = cell('20', 'phone', second);
    event = await seedEvent([first, another, later]);
    const otherEvent = await seedEvent([first]);
    await request(alice, first);
    await assert.rejects(
      () => request(alice, another),
      hasError('failed-precondition', /You/),
    );
    await request(alice, later);
    await request(alice, first, 'reserve', null, undefined, otherEvent);
    assert.equal((await shiftRef(later).get()).get('reservedBy'), alice);
    assert.equal(
      (await shiftRef(first, otherEvent).get()).get('reservedBy'),
      alice,
    );
  });

  it('permits three distinct operators, more bookings through reuse, and partial release', async () => {
    const alicePhone = cell('20', 'phone');
    const benDigital = cell('40', 'digital');
    const benMoreDigital = cell('80', 'digital');
    const caseyCw = cell('15', 'cw');
    const danaDigital = cell('17', 'digital');
    const benSameBand = cell('40', 'phone');
    const benBlockedBand = cell('20', 'digital');
    event = await seedEvent([
      alicePhone,
      benDigital,
      benMoreDigital,
      caseyCw,
      danaDigital,
      benSameBand,
      benBlockedBand,
    ]);
    const a = await request(alice, alicePhone);
    const b = await request(ben, benDigital);
    const c = await request(ben, benMoreDigital);
    await request(casey, caseyCw);
    assert.equal(Object.keys((await slotRef().get()).get('entries')).length, 4);
    await assert.rejects(
      () => request(ben, benBlockedBand),
      hasError('failed-precondition', /W0AAA.*20/),
    );
    await assert.rejects(
      () => request(ben, benSameBand),
      hasError('failed-precondition', /W0AAA.*phone/),
    );
    await assert.rejects(
      () => request(dana, danaDigital),
      hasError('failed-precondition', /W0BBB.*digital/),
    );
    await request(alice, alicePhone, 'cancel', a.reservationVersion);
    await request(ben, benSameBand); // Same band with his existing 40 m digital.
    await request(ben, benDigital, 'cancel', b.reservationVersion);
    await assert.rejects(
      () => request(dana, danaDigital),
      hasError('failed-precondition', /W0BBB.*digital/),
    );
    await request(ben, benMoreDigital, 'cancel', c.reservationVersion);
    await request(dana, danaDigital);
    const entries = (await slotRef().get()).get('entries');
    assert.deepEqual(
      Object.keys(entries).sort(),
      [shiftId(benSameBand), shiftId(caseyCw), shiftId(danaDigital)].sort(),
    );
  });

  it('prevents stale cancellation, assignment, and empty-cell ABA writes', async () => {
    const target = cell('20', 'phone');
    event = await seedEvent([target]);
    const a = await request(alice, target);
    await assert.rejects(
      () => request(alice, target),
      hasError('already-exists', /You/),
    );
    await assert.rejects(
      () => request(ben, target, 'cancel', a.reservationVersion),
      hasError('permission-denied'),
    );
    // Owners can still cancel a future shift after an approval is withdrawn.
    await event.collection('approvals').doc(alice).delete();
    const empty = await request(alice, target, 'cancel', a.reservationVersion);
    assert.ok(empty.reservationVersion);
    assert.notEqual(empty.reservationVersion, a.reservationVersion);
    await assert.rejects(
      () => request(ben, target),
      hasError('failed-precondition', /changed/),
    );
    await assert.rejects(
      () => request(eventAdmin, target, 'assign', null, authOnlyOperator),
      hasError('failed-precondition', /changed/),
    );
    const b = await request(ben, target, 'reserve', empty.reservationVersion);
    await assert.rejects(
      () => request(alice, target, 'cancel', a.reservationVersion),
      hasError('failed-precondition', /changed/),
    );
    assert.equal(
      (await shiftRef(target).get()).get('reservationVersion'),
      b.reservationVersion,
    );
    assert.equal((await event.collection('reservationAudit').get()).size, 0);
  });

  it('audits overrides and clear, allowing missing profiles and policy conflicts', async () => {
    const booked = cell('20', 'phone');
    const replacement = cell('40', 'phone');
    const blocked = cell('80', 'phone');
    event = await seedEvent([booked, replacement, blocked]);
    await request(ben, booked);
    const original = await request(ben, replacement);
    const override = await request(
      eventAdmin,
      replacement,
      'assign',
      original.reservationVersion,
      authOnlyOperator,
    );
    assert.deepEqual(
      (await shiftRef(replacement).get()).get('reservedDetails'),
      {},
    );
    assert.equal((await shiftRef(booked).get()).get('reservedBy'), ben);
    await assert.rejects(
      () => request(ben, blocked),
      hasError('failed-precondition', /Another operator.*phone/),
    );
    await assert.rejects(
      () => request(alice, replacement),
      hasError('already-exists', /Another operator/),
    );
    await assert.rejects(
      () =>
        request(eventAdmin, replacement, 'clear', original.reservationVersion),
      hasError('failed-precondition', /changed/),
    );
    const cleared = await request(
      eventAdmin,
      replacement,
      'clear',
      override.reservationVersion,
    );
    assert.notEqual(cleared.reservationVersion, override.reservationVersion);
    assert.equal((await shiftRef(replacement).get()).get('reservedBy'), null);
    assert.equal(
      (await shiftRef(replacement).get()).get('reservationVersion'),
      cleared.reservationVersion,
    );
    assert.deepEqual(Object.keys((await slotRef().get()).get('entries')), [
      shiftId(booked),
    ]);
    await request(ben, blocked);

    const audit = (await event.collection('reservationAudit').get()).docs.map(
      (doc) => doc.data(),
    );
    assert.equal(audit.length, 2);
    const assign = audit.find((entry) => entry.action === 'assign');
    const clear = audit.find((entry) => entry.action === 'clear');
    assert.ok(assign);
    assert.ok(clear);
    for (const entry of audit) {
      assert.equal(entry.actorUid, eventAdmin);
      assert.equal(entry.targetUid, authOnlyOperator);
      assert.equal(entry.shiftId, shiftId(replacement));
      assert.equal(entry.slotStartUtcMillis, start);
      assert.ok(entry.time instanceof Timestamp);
    }
    assert.equal(assign.previous.reservedBy, ben);
    assert.equal(assign.next.reservedBy, authOnlyOperator);
    assert.equal(assign.previousVersion, original.reservationVersion);
    assert.equal(clear.previous.reservedBy, authOnlyOperator);
    assert.equal(clear.next, null);
    assert.equal(clear.reservationVersion, cleared.reservationVersion);
  });

  it('requires explicit event-admin authority and an existing Auth target for overrides', async () => {
    const target = cell('20', 'phone');
    event = await seedEvent([target]);
    await assert.rejects(
      () => request(alice, target, 'assign', null, unknownOperator),
      hasError('permission-denied'),
    );
    await assert.rejects(
      () => request(alice, target, 'clear'),
      hasError('permission-denied'),
    );
    await assert.rejects(
      () => request(eventAdmin, target, 'assign', null, unknownOperator),
      hasError('not-found'),
    );
    await assert.rejects(
      () => request(eventAdmin, target),
      hasError('permission-denied', /approval/),
    );
    await assert.rejects(
      () => request(authOnlyOperator, target),
      hasError('permission-denied', /approval/),
    );
    await event
      .collection('approvals')
      .doc(authOnlyOperator)
      .set({ status: 'Approved' });
    await assert.rejects(
      () => request(authOnlyOperator, target),
      hasError('failed-precondition', /profile/),
    );
    assert.deepEqual((await slotRef().get()).data(), { entries: {} });
    assert.equal((await event.collection('reservationAudit').get()).size, 0);
  });

  it('rejects forbidden self-service pairs and ended shifts, not admin overrides', async () => {
    const past = Date.UTC(2000, 0, 1);
    const ended = cell('20', 'phone', past);
    const forbiddenPair = cell('30', 'phone');
    event = await seedEvent([ended, forbiddenPair], past);
    await assert.rejects(
      () => request(alice, ended),
      hasError('failed-precondition', /ended/),
    );
    await assert.rejects(
      () => request(alice, forbiddenPair),
      hasError('failed-precondition', /30 m/),
    );
    const override = await request(
      eventAdmin,
      ended,
      'assign',
      null,
      authOnlyOperator,
    );
    await assert.rejects(
      () =>
        request(authOnlyOperator, ended, 'cancel', override.reservationVersion),
      hasError('failed-precondition', /ended/),
    );
    await request(eventAdmin, ended, 'clear', override.reservationVersion);
    await request(eventAdmin, forbiddenPair, 'assign', null, authOnlyOperator);
    assert.equal((await shiftRef(ended).get()).get('reservedBy'), null);
    assert.equal(
      (await shiftRef(forbiddenPair).get()).get('reservedBy'),
      authOnlyOperator,
    );
  });

  it('rejects noncanonical cells, out-of-bounds slots, and missing slot state', async () => {
    const target = cell('20', 'phone');
    const before = cell('20', 'phone', start - TWO_HOURS_IN_MS);
    const after = cell('20', 'phone', inclusiveEnd + 1000);
    const oddHour = cell('20', 'phone', start + TWO_HOURS_IN_MS / 2);
    const fractional = cell('20', 'phone', start + 1);
    const unknownBand = cell('999', 'phone');
    const unknownMode = cell('20', 'voice');
    event = await seedEvent([
      target,
      before,
      after,
      oddHour,
      fractional,
      unknownBand,
      unknownMode,
    ]);
    for (const shift of [
      before,
      after,
      oddHour,
      fractional,
      unknownBand,
      unknownMode,
    ]) {
      await assert.rejects(
        () => request(alice, shift),
        hasError('failed-precondition', /inconsistent/),
      );
    }
    await shiftRef(target).update({ band: '40' });
    await assert.rejects(
      () => request(alice, target),
      hasError('failed-precondition', /inconsistent/),
    );
    await shiftRef(target).update({ band: '20' });
    await slotRef().delete();
    await assert.rejects(
      () => request(alice, target),
      hasError('failed-precondition', /inconsistent/),
    );
    assert.deepEqual((await shiftRef(target).get()).data(), target);
    assert.equal((await slotRef().get()).exists, false);
  });

  it('fails closed without overwriting divergent target state or writing an audit', async () => {
    const target = cell('20', 'phone');
    event = await seedEvent([target]);
    const booked = await request(alice, target);
    const original = (await slotRef().get()).data();
    const entryId = shiftId(target);
    await slotRef().update({ [`entries.${entryId}.reservedBy`]: ben });
    const divergentSlot = (await slotRef().get()).data();
    await assert.rejects(
      () => request(eventAdmin, target, 'clear', booked.reservationVersion),
      hasError('failed-precondition', /inconsistent/),
    );
    assert.deepEqual((await slotRef().get()).data(), divergentSlot);
    await slotRef().set(original!);
    await shiftRef(target).update({
      reservationVersion: 'mismatched-read-model',
    });
    await assert.rejects(
      () =>
        request(
          eventAdmin,
          target,
          'assign',
          'mismatched-read-model',
          authOnlyOperator,
        ),
      hasError('failed-precondition', /inconsistent/),
    );
    assert.deepEqual((await slotRef().get()).data(), original);
    assert.equal((await shiftRef(target).get()).get('reservedBy'), alice);
    assert.equal(
      (await shiftRef(target).get()).get('reservationVersion'),
      'mismatched-read-model',
    );
    assert.equal((await event.collection('reservationAudit').get()).size, 0);
  });

  it('refuses band-mode-pair and unknown reservation policies', async () => {
    const target = cell('20', 'phone');
    event = await seedEvent([target]);
    await event.update({
      reservationPolicy: FieldValue.delete(),
    });
    await assert.rejects(
      () => request(alice, target),
      hasError('failed-precondition', /system/),
    );
    await event.update({ reservationPolicy: 'unknown-policy' });
    await assert.rejects(
      () => request(alice, target),
      hasError('failed-precondition', /system/),
    );
    assert.deepEqual((await shiftRef(target).get()).data(), target);
  });
});
