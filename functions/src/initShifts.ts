import * as admin from 'firebase-admin';
import { Firestore, Timestamp } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { HttpsError, onRequest } from 'firebase-functions/v2/https';

import {
  BANDS,
  MODES,
  Shift,
  shiftId,
  SUPER_ADMIN_ID,
  TWO_HOURS_IN_MS,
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
      response.status(500).send({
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
  const { startTime, endTime } = data;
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
  for (const [time, slot] of slots) {
    const refs = [...slot.keys()].map((id) => shifts.doc(id));
    await firestore.runTransaction(async (transaction) => {
      // Do not continue writing from a stale initialization plan if the event was changed.
      const current = (await transaction.get(event)).data();
      if (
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

      // Create missing cells only; never reset an existing reservation.
      for (const cell of cells) {
        if (!cell.exists) transaction.create(cell.ref, slot.get(cell.id)!);
      }
    });
  }
  return allIds.size;
}
