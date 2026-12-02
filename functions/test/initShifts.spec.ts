import * as assert from 'assert';
import * as admin from 'firebase-admin';
import { Timestamp } from 'firebase-admin/firestore';
import { HttpsError } from 'firebase-functions/v2/https';
import {
  BANDS,
  MODES,
  shiftId,
  TWO_HOURS_IN_MS,
  UNIQUE_BAND_AND_MODE,
} from 'w1aw-schedule-shared';

import { initializeEventShifts } from '../src/initShifts';

describe('initShifts', () => {
  it('should generate time slots with zero milliseconds', () => {
    // Simulate the calcTimeSlots function behavior
    const startTimeWithMs = new Date('2026-05-27T00:00:00.227Z'); // Has 227 milliseconds
    const endTime = new Date('2026-05-27T04:00:00Z');

    const timeSlots: Date[] = [];
    let currentTimeSlot = startTimeWithMs;
    while (currentTimeSlot < endTime) {
      // Zero out milliseconds to match browser behavior
      const normalizedSlot = new Date(currentTimeSlot.getTime());
      normalizedSlot.setMilliseconds(0);
      timeSlots.push(normalizedSlot);
      currentTimeSlot = new Date(currentTimeSlot.getTime() + TWO_HOURS_IN_MS);
    }

    // Verify all time slots have zero milliseconds
    timeSlots.forEach((slot) => {
      assert.equal(
        slot.getMilliseconds(),
        0,
        `Time slot ${slot.toISOString()} should have 0 milliseconds`,
      );
    });
  });

  it('should generate consistent shift IDs regardless of input milliseconds', () => {
    // Create two timestamps: one with milliseconds, one without
    const dateWithMs = new Date('2026-05-27T14:00:00.227Z');
    const dateWithoutMs = new Date('2026-05-27T14:00:00.000Z');

    // Normalize the date with milliseconds (as calcTimeSlots does)
    const normalizedDate = new Date(dateWithMs.getTime());
    normalizedDate.setMilliseconds(0);

    // Create Timestamps from both dates
    const timestampFromNormalized = Timestamp.fromDate(normalizedDate);
    const timestampFromClean = Timestamp.fromDate(dateWithoutMs);

    // Generate shift IDs for the same band and mode
    const shiftFromNormalized = shiftId({
      time: timestampFromNormalized,
      band: '20',
      mode: 'phone',
    });

    const shiftFromClean = shiftId({
      time: timestampFromClean,
      band: '20',
      mode: 'phone',
    });

    // Verify both generate the same shift ID
    assert.equal(
      shiftFromNormalized,
      shiftFromClean,
      'Shift IDs should match when timestamps have the same time but different milliseconds',
    );

    // Verify the timestamp milliseconds are zero
    assert.equal(
      timestampFromNormalized.toMillis() % 1000,
      0,
      'Normalized timestamp should have 0 milliseconds',
    );
    assert.equal(
      timestampFromClean.toMillis() % 1000,
      0,
      'Clean timestamp should have 0 milliseconds',
    );
  });

  it('should match the exact example from the bug report', () => {
    // From the bug report:
    // Browser: shiftId input: 1779840000000-20-phone, output: 9adbca2f
    // initShifts (before fix): shiftId input: 1779840000227-20-phone, output: 16f3288

    // Create a timestamp with the exact milliseconds from the bug report
    const timestampMs = 1779840000227;
    const dateWithMs = new Date(timestampMs);

    // Normalize it (as the fix does)
    const normalizedDate = new Date(dateWithMs.getTime());
    normalizedDate.setMilliseconds(0);
    const normalizedTimestamp = Timestamp.fromDate(normalizedDate);

    // Verify the normalized timestamp has the expected milliseconds
    assert.equal(
      normalizedTimestamp.toMillis(),
      1779840000000,
      'Normalized timestamp should have milliseconds zeroed out',
    );

    // Generate shift ID
    const sid = shiftId({
      time: normalizedTimestamp,
      band: '20',
      mode: 'phone',
    });

    // Verify it matches the expected hash from the browser
    assert.equal(
      sid,
      '9adbca2f',
      'Shift ID should match browser-generated hash',
    );
  });
});

describe('initShifts Firestore integration', function () {
  this.timeout(30000);
  const id = 'initialization-test';
  const start = Date.parse('2027-05-27T00:00:00Z');
  const shiftsPerSlot = BANDS.length * MODES.length;
  const failClosed = (error: unknown) =>
    error instanceof HttpsError && error.code === 'failed-precondition';
  let db: FirebaseFirestore.Firestore;
  let event: FirebaseFirestore.DocumentReference;

  function slot(time = start) {
    return event.collection('reservationSlots').doc(String(time));
  }
  function shift(time = start) {
    const data = {
      time: Timestamp.fromMillis(time),
      band: '20',
      mode: 'phone',
      reservedBy: null,
      reservedDetails: null,
    };
    return { data, ref: event.collection('shifts').doc(shiftId(data)) };
  }

  before(() => {
    if (!process.env.FIRESTORE_EMULATOR_HOST) {
      throw new Error('Firestore emulator is required for integration tests.');
    }
    if (!admin.apps.length) admin.initializeApp({ projectId: 'w1aw-test' });
    db = admin.firestore();
    event = db.collection('events').doc(id);
  });
  beforeEach(async () => {
    await event.set({
      startTime: Timestamp.fromMillis(start),
      endTime: Timestamp.fromMillis(start + 2 * TWO_HOURS_IN_MS - 1000),
      reservationPolicy: UNIQUE_BAND_AND_MODE,
    });
  });
  afterEach(async () => db.recursiveDelete(event));

  it('creates canonical slots and every shift through the inclusive end', async () => {
    assert.equal(await initializeEventShifts(db, id), 2 * shiftsPerSlot);
    assert.deepEqual((await slot().get()).data(), { entries: {} });
    assert.deepEqual((await slot(start + TWO_HOURS_IN_MS).get()).data(), {
      entries: {},
    });
    assert.ok(!(await slot(start + 2 * TWO_HOURS_IN_MS).get()).exists);
    assert.deepEqual((await shift().ref.get()).data(), shift().data);
    assert.equal(
      (await event.collection('shifts').get()).size,
      2 * shiftsPerSlot,
    );
  });

  it('never overwrites a booked shift or its slot entry on rerun', async () => {
    await initializeEventShifts(db, id);
    const { ref, data } = shift();
    const booked = {
      ...data,
      reservedBy: 'operator',
      reservedDetails: { callsign: 'W0AAA' },
      reservationVersion: 'booked-version',
    };
    const entries = {
      [ref.id]: {
        band: data.band,
        mode: data.mode,
        reservedBy: 'operator',
        callsign: 'W0AAA',
        reservationVersion: booked.reservationVersion,
      },
    };
    await db.batch().set(ref, booked).set(slot(), { entries }).commit();
    const originalUpdate = (await slot().get()).updateTime;
    assert.equal(await initializeEventShifts(db, id), 2 * shiftsPerSlot);
    assert.deepEqual((await ref.get()).data(), booked);
    assert.deepEqual((await slot().get()).data(), { entries });
    assert.deepEqual((await slot().get()).updateTime, originalUpdate);
  });

  it('does not seed a missing slot over a pre-existing booked cell', async () => {
    const { ref, data } = shift();
    const booked = { ...data, reservedBy: 'operator', reservedDetails: {} };
    await ref.create(booked);
    await assert.rejects(() => initializeEventShifts(db, id), failClosed);
    assert.deepEqual((await ref.get()).data(), booked);
    assert.ok(!(await slot().get()).exists);
    assert.equal((await event.collection('shifts').get()).size, 1);
  });

  it('leaves a mismatched slot untouched', async () => {
    await initializeEventShifts(db, id);
    const { ref } = shift();
    await ref.update({ reservedBy: 'operator', reservedDetails: {} });
    await assert.rejects(() => initializeEventShifts(db, id), failClosed);
    assert.equal((await ref.get()).get('reservedBy'), 'operator');
    assert.deepEqual((await slot().get()).data(), { entries: {} });
  });

  it('resumes after a failed later slot without recreating the first one', async () => {
    const next = start + TWO_HOURS_IN_MS;
    const stray = event.collection('shifts').doc('noncanonical-id');
    await stray.create(shift(next).data);
    await assert.rejects(() => initializeEventShifts(db, id), failClosed);
    const first = await slot().get();
    assert.ok(first.exists);
    assert.ok(!(await slot(next).get()).exists);
    assert.ok(!(await shift(next).ref.get()).exists);

    await stray.delete();
    assert.equal(await initializeEventShifts(db, id), 2 * shiftsPerSlot);
    assert.deepEqual((await slot().get()).updateTime, first.updateTime);
    assert.deepEqual((await slot(next).get()).data(), { entries: {} });
  });

  it('does not recreate a previously initialized slot if the whole grid is deleted', async () => {
    await initializeEventShifts(db, id);
    const batch = db.batch().delete(slot());
    for (const cell of (
      await event
        .collection('shifts')
        .where('time', '==', Timestamp.fromMillis(start))
        .get()
    ).docs) {
      batch.delete(cell.ref);
    }
    await batch.commit();
    await assert.rejects(() => initializeEventShifts(db, id), failClosed);
    assert.ok(!(await slot().get()).exists);
    assert.ok(!(await shift().ref.get()).exists);
  });

  it('preserves default policy reservations and creates no private slot records', async () => {
    await event.update({
      reservationPolicy: admin.firestore.FieldValue.delete(),
      startTime: Timestamp.fromMillis(start + 227),
    });
    const { ref, data } = shift();
    const booked = { ...data, reservedBy: 'operator', reservedDetails: {} };
    await ref.create(booked);
    assert.equal(await initializeEventShifts(db, id), 2 * shiftsPerSlot);
    assert.deepEqual((await ref.get()).data(), booked);
    assert.ok((await event.collection('reservationSlots').get()).empty);
    assert.equal(
      (await event.collection('shifts').get()).size,
      2 * shiftsPerSlot,
    );
  });

  it('rejects unknown policy values without writing shifts', async () => {
    await event.update({ reservationPolicy: null });
    await assert.rejects(() => initializeEventShifts(db, id), failClosed);
    assert.ok((await event.collection('shifts').get()).empty);
    assert.ok((await event.collection('reservationSlots').get()).empty);
  });
});
