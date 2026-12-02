import * as admin from 'firebase-admin';
import { Firestore, Timestamp } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { HttpsError, onRequest } from 'firebase-functions/v2/https';

import {
  BAND_MODE_PAIR,
  BANDS,
  MODES,
  Shift,
  shiftId,
  SUPER_ADMIN_ID,
  TWO_HOURS_IN_MS,
  UNIQUE_BAND_AND_MODE,
} from 'w1aw-schedule-shared';
import { validateFirebaseIdToken } from './validateFirebaseToken';

export const initShifts = onRequest(
  { memory: '512MiB', timeoutSeconds: 540, cors: true },
  async (request, response) => {
    const user = await validateFirebaseIdToken(request, response);
    if (!user) return; // validateFirebaseIdToken already sent an error.
    if (user.uid !== SUPER_ADMIN_ID) {
      response
        .status(403)
        .send({ error: 'Only the super-admin can initialize shifts' });
      return;
    }

    const eventId = request.query.eventId;
    if (typeof eventId !== 'string' || !eventId || eventId.includes('/')) {
      response
        .status(400)
        .send({ error: 'A valid eventId query parameter is required' });
      return;
    }

    try {
      const shiftCount = await initializeEventShifts(
        admin.firestore(),
        eventId,
      );
      logger.info('Verified initialized shifts', { eventId, shiftCount });
      response.send({ shiftCount });
    } catch (error) {
      if (error instanceof HttpsError) {
        response
          .status(error.httpErrorCode.status)
          .send({ error: error.message });
        return;
      }
      logger.error('Shift initialization failed', { eventId, error });
      response
        .status(500)
        .send({
          error:
            'Unable to initialize shifts; retrying will not overwrite existing shifts.',
        });
    }
  },
);

export async function initializeEventShifts(
  firestore: Firestore,
  eventId: string,
): Promise<number> {
  const event = firestore.collection('events').doc(eventId);
  const eventSnapshot = await event.get();
  const data = eventSnapshot.data();
  if (!data) throw new HttpsError('not-found', 'Event not found');
  const { startTime, endTime, reservationPolicy } = data;
  if (
    reservationPolicy !== undefined &&
    reservationPolicy !== BAND_MODE_PAIR &&
    reservationPolicy !== UNIQUE_BAND_AND_MODE
  ) {
    throw new HttpsError('failed-precondition', 'Unknown reservation policy.');
  }
  if (
    !(startTime instanceof Timestamp) ||
    !(endTime instanceof Timestamp) ||
    endTime.toMillis() <= startTime.toMillis()
  ) {
    throw new HttpsError(
      'invalid-argument',
      'Event startTime and endTime must be valid and increasing',
    );
  }
  const unique = reservationPolicy === UNIQUE_BAND_AND_MODE;
  if (
    unique &&
    (startTime.nanoseconds !== 0 ||
      endTime.nanoseconds !== 0 ||
      startTime.toMillis() % TWO_HOURS_IN_MS !== 0 ||
      (endTime.toMillis() + 1000) % TWO_HOURS_IN_MS !== 0)
  ) {
    throw new HttpsError(
      'failed-precondition',
      'This event must use two-hour UTC slots and an inclusive end.',
    );
  }

  const slots = new Map<number, Map<string, Shift>>();
  const allIds = new Set<string>();
  for (
    let time = startTime.toMillis();
    time < endTime.toMillis();
    time += TWO_HOURS_IN_MS
  ) {
    // Legacy events can have sub-second start times. Their historical cell IDs use whole seconds.
    const canonicalTime = Math.floor(time / 1000) * 1000;
    const timestamp = Timestamp.fromMillis(canonicalTime);
    const slot = new Map<string, Shift>();
    for (const band of BANDS) {
      for (const mode of MODES) {
        const shift: Shift = {
          time: timestamp,
          band,
          mode,
          reservedBy: null,
          reservedDetails: null,
        };
        const id = shiftId(shift);
        if (allIds.has(id)) {
          throw new HttpsError(
            'failed-precondition',
            'Two event shifts have the same shift ID.',
          );
        }
        allIds.add(id);
        slot.set(id, shift);
      }
    }
    slots.set(canonicalTime, slot);
  }

  const shifts = event.collection('shifts');
  const reservationSlots = event.collection('reservationSlots');
  for (const [time, slot] of slots) {
    const slotRef = reservationSlots.doc(String(time));
    const refs = [...slot.keys()].map((id) => shifts.doc(id));
    await firestore.runTransaction(async (transaction) => {
      // Do not continue writing from a stale initialization plan if the event was changed.
      const current = (await transaction.get(event)).data();
      if (
        current?.reservationPolicy !== reservationPolicy ||
        !(current?.startTime instanceof Timestamp) ||
        !startTime.isEqual(current.startTime) ||
        !(current.endTime instanceof Timestamp) ||
        !endTime.isEqual(current.endTime)
      ) {
        throw new HttpsError(
          'failed-precondition',
          'Event changed during initialization.',
        );
      }
      const cells = await transaction.getAll(...refs);
      const existing = cells.filter((cell) => cell.exists);
      const inconsistent = () =>
        new HttpsError(
          'failed-precondition',
          `Shift data for UTC slot ${time} is inconsistent; investigate before initializing it.`,
        );
      for (const cell of existing) {
        const expected = slot.get(cell.id)!;
        const actual = cell.data()!;
        if (
          !(actual.time instanceof Timestamp) ||
          !actual.time.isEqual(expected.time as Timestamp) ||
          actual.band !== expected.band ||
          actual.mode !== expected.mode
        ) {
          throw inconsistent();
        }
      }

      if (unique) {
        // The progress cursor advances in the same commit as the grid and slot record.
        // A deleted slot cannot be silently recreated, even if all its cells were also deleted.
        const initializedThrough: unknown =
          current.reservationInitializedThrough;
        if (
          initializedThrough !== undefined &&
          (typeof initializedThrough !== 'number' ||
            !slots.has(initializedThrough))
        )
          throw inconsistent();
        const previousTime =
          initializedThrough ?? startTime.toMillis() - TWO_HOURS_IN_MS;
        if (time > previousTime + TWO_HOURS_IN_MS) throw inconsistent();

        const state = await transaction.get(slotRef);
        // Catch old or malformed cell IDs in this slot as well as canonical cells.
        const slotCells = await transaction.get(
          shifts
            .where('time', '>=', Timestamp.fromMillis(time))
            .where('time', '<', Timestamp.fromMillis(time + TWO_HOURS_IN_MS)),
        );
        if (
          slotCells.size !== existing.length ||
          slotCells.docs.some((cell) => !slot.has(cell.id))
        ) {
          throw inconsistent();
        }
        if (state.exists) {
          // This path creates the slot and full grid together. Never repair an existing slot,
          // even to add a missing cell: doing so would obscure an integrity problem.
          if (
            existing.length !== refs.length ||
            !matchesOccupancy(existing, state.get('entries'))
          ) {
            throw inconsistent();
          }
          if (time > previousTime)
            transaction.update(event, { reservationInitializedThrough: time });
          return;
        }
        // A missing slot with any pre-existing shifts is not a blank slate, even if they look empty.
        if (existing.length || time <= previousTime) throw inconsistent();
        transaction.create(slotRef, { entries: {} });
        transaction.update(event, { reservationInitializedThrough: time });
      }

      // Create, never overwrite. The complete opted-in slot commits atomically; retries can
      // skip those already committed and continue from the first missing slot.
      for (const cell of cells) {
        if (!cell.exists) transaction.create(cell.ref, slot.get(cell.id)!);
      }
    });
  }
  return allIds.size;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null &&
  typeof value === 'object' &&
  (Object.getPrototypeOf(value) === Object.prototype ||
    Object.getPrototypeOf(value) === null);

function matchesOccupancy(
  cells: FirebaseFirestore.DocumentSnapshot[],
  entries: unknown,
): boolean {
  if (!isRecord(entries)) return false;
  let booked = 0;
  for (const cell of cells) {
    const shift = cell.data()!;
    const entry = entries[cell.id];
    const validVersion =
      typeof shift.reservationVersion === 'string' &&
      shift.reservationVersion.length > 0 &&
      shift.reservationVersion.length <= 128;
    if (shift.reservationVersion !== undefined && !validVersion) return false;
    if (shift.reservedBy === null) {
      if (entry !== undefined || shift.reservedDetails !== null) return false;
    } else {
      if (
        typeof shift.reservedBy !== 'string' ||
        !shift.reservedBy.length ||
        shift.reservedBy.length > 128 ||
        !isRecord(shift.reservedDetails) ||
        !validVersion ||
        !isRecord(entry) ||
        entry.reservedBy !== shift.reservedBy ||
        entry.band !== shift.band ||
        entry.mode !== shift.mode ||
        entry.reservationVersion !== shift.reservationVersion ||
        (entry.callsign !== undefined && typeof entry.callsign !== 'string') ||
        entry.callsign !== shift.reservedDetails.callsign
      )
        return false;
      booked++;
    }
  }
  return booked === Object.keys(entries).length;
}
