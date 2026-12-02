import { randomUUID } from 'node:crypto';
import * as admin from 'firebase-admin';
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { HttpsError, onCall } from 'firebase-functions/v2/https';
import {
  BANDS,
  formatReservationConflict,
  MODES,
  reservationConflict,
  ReservationRequest,
  shiftId,
  TWO_HOURS_IN_MS,
  UNIQUE_BAND_AND_MODE,
} from 'w1aw-schedule-shared';

type SlotEntry = {
  band: string;
  mode: string;
  reservedBy: string;
  reservationVersion: string;
  callsign?: string;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null &&
  typeof value === 'object' &&
  (Object.getPrototypeOf(value) === Object.prototype ||
    Object.getPrototypeOf(value) === null);

const isDocumentId = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.trim().length > 0 &&
  Buffer.byteLength(value) <= 1500 &&
  value !== '.' &&
  value !== '..' &&
  !value.includes('/') &&
  !/^__.*__$/.test(value);

const isUid = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 128;

const isVersion = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 128;

// Only use a display callsign; never expose arbitrary profile text in a conflict.
function displayCallsign(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const callsign = value.trim();
  return /^[a-z0-9][a-z0-9/-]{0,29}$/i.test(callsign) ? callsign : undefined;
}

function parseInput(value: unknown): ReservationRequest {
  if (!isRecord(value)) {
    throw new HttpsError(
      'invalid-argument',
      'Reservation details are required.',
    );
  }
  const { eventId, shiftId, action, targetUid, expectedVersion } = value;
  if (
    !isDocumentId(eventId) ||
    !isDocumentId(shiftId) ||
    (action !== 'reserve' &&
      action !== 'cancel' &&
      action !== 'assign' &&
      action !== 'clear') ||
    (expectedVersion !== null && !isVersion(expectedVersion)) ||
    (action === 'assign' ? !isUid(targetUid) : targetUid !== undefined)
  ) {
    throw new HttpsError('invalid-argument', 'Invalid reservation request.');
  }
  return {
    eventId,
    shiftId,
    action,
    expectedVersion,
    ...(typeof targetUid === 'string' ? { targetUid } : {}),
  };
}

function requireEvent(
  snapshot: FirebaseFirestore.DocumentSnapshot,
  actorUid: string,
  adminAction: boolean,
): FirebaseFirestore.DocumentData {
  const event = snapshot.data();
  if (!event) throw new HttpsError('not-found', 'Event not found.');
  if (
    adminAction &&
    (!Array.isArray(event.admins) || !event.admins.includes(actorUid))
  ) {
    throw new HttpsError(
      'permission-denied',
      'Only event admins can change another operator’s reservation.',
    );
  }
  if (event.reservationPolicy !== UNIQUE_BAND_AND_MODE) {
    throw new HttpsError(
      'failed-precondition',
      'This event does not use this reservation system.',
    );
  }
  return event;
}

export const mutateReservation = onCall(
  async (request): Promise<{ reservationVersion: string | null }> => {
    if (!request.auth) {
      throw new HttpsError(
        'unauthenticated',
        'Sign in to manage reservations.',
      );
    }
    const actorUid = request.auth.uid;
    const input = parseInput(request.data);
    const firestore = admin.firestore();
    const eventRef = firestore.collection('events').doc(input.eventId);
    const shiftRef = eventRef.collection('shifts').doc(input.shiftId);
    const adminAction = input.action === 'assign' || input.action === 'clear';
    const targetUid = input.targetUid ?? actorUid;
    const version = randomUUID();
    const auditRef = eventRef.collection('reservationAudit').doc();

    const integrityError = (reason: string): never => {
      logger.error('Reservation state needs reconciliation', {
        eventId: input.eventId,
        shiftId: input.shiftId,
        reason,
      });
      throw new HttpsError(
        'failed-precondition',
        'The schedule data is inconsistent. Contact the event coordinator.',
      );
    };

    if (input.action === 'assign') {
      // Do not expose Auth account existence to non-admins. Recheck the
      // event and its admin list inside the transaction before writing.
      requireEvent(await eventRef.get(), actorUid, true);
      try {
        await admin.auth().getUser(targetUid);
      } catch (error) {
        if ((error as { code?: string }).code === 'auth/user-not-found') {
          throw new HttpsError(
            'not-found',
            'The target operator was not found.',
          );
        }
        throw error;
      }
    }

    try {
      return await firestore.runTransaction(async (transaction) => {
        const event = requireEvent(
          await transaction.get(eventRef),
          actorUid,
          adminAction,
        );
        const shift = (await transaction.get(shiftRef)).data();
        if (!shift) throw new HttpsError('not-found', 'Shift not found.');
        const { time, band, mode, reservedBy, reservedDetails } = shift;
        const { startTime, endTime } = event;
        if (
          !(time instanceof Timestamp) ||
          time.nanoseconds !== 0 ||
          time.toMillis() % TWO_HOURS_IN_MS !== 0 ||
          !BANDS.includes(band) ||
          !MODES.includes(mode) ||
          shiftId({ time, band, mode }) !== input.shiftId ||
          !(startTime instanceof Timestamp) ||
          startTime.nanoseconds !== 0 ||
          startTime.toMillis() % TWO_HOURS_IN_MS !== 0 ||
          !(endTime instanceof Timestamp) ||
          endTime.nanoseconds !== 0 ||
          (endTime.toMillis() + 1000) % TWO_HOURS_IN_MS !== 0 ||
          time.toMillis() < startTime.toMillis() ||
          // createEvent stores the inclusive last second, not the next
          // shift boundary. The last complete shift must remain bookable.
          time.toMillis() + TWO_HOURS_IN_MS - 1000 > endTime.toMillis()
        ) {
          return integrityError('Shift is not a canonical cell in this event');
        }
        const slotTime = time.toMillis();
        const slotRef = eventRef
          .collection('reservationSlots')
          .doc(`${slotTime}`);
        const storedEntries: unknown = (await transaction.get(slotRef)).get(
          'entries',
        );
        if (!isRecord(storedEntries)) {
          return integrityError('Slot record missing or malformed');
        }
        const entries: Record<string, SlotEntry> = {};
        for (const [id, entry] of Object.entries(storedEntries)) {
          if (
            !isRecord(entry) ||
            typeof entry.band !== 'string' ||
            typeof entry.mode !== 'string' ||
            !BANDS.includes(entry.band) ||
            !MODES.includes(entry.mode) ||
            shiftId({ time, band: entry.band, mode: entry.mode }) !== id ||
            !isUid(entry.reservedBy) ||
            !isVersion(entry.reservationVersion) ||
            (entry.callsign !== undefined &&
              (typeof entry.callsign !== 'string' ||
                displayCallsign(entry.callsign) !== entry.callsign))
          ) {
            return integrityError('Malformed booking in slot record');
          }
          entries[id] = {
            band: entry.band,
            mode: entry.mode,
            reservedBy: entry.reservedBy,
            reservationVersion: entry.reservationVersion,
            ...(entry.callsign !== undefined
              ? { callsign: entry.callsign }
              : {}),
          };
        }
        const previous = entries[input.shiftId];
        const rawVersion: unknown = shift.reservationVersion;
        if (rawVersion !== undefined && !isVersion(rawVersion)) {
          return integrityError('Malformed shift reservation version');
        }
        const currentVersion = rawVersion ?? null;
        if (
          reservedBy === null
            ? previous !== undefined || reservedDetails !== null
            : !isUid(reservedBy) ||
              !previous ||
              previous.reservedBy !== reservedBy ||
              previous.band !== band ||
              previous.mode !== mode ||
              previous.reservationVersion !== currentVersion ||
              !isRecord(reservedDetails) ||
              reservedDetails.callsign !== previous.callsign
        ) {
          return integrityError('Target shift and slot booking disagree');
        }

        // For a same-cell race, explain the booking rather than just the
        // version conflict. Either way, a reserve never overwrites a booking.
        if (input.action === 'reserve' && previous) {
          throw new HttpsError(
            'already-exists',
            previous.reservedBy === actorUid
              ? 'You already have this shift reserved.'
              : `${previous.callsign ?? 'Another operator'} has this shift reserved.`,
          );
        }
        if (input.expectedVersion !== currentVersion) {
          throw new HttpsError(
            'failed-precondition',
            'This reservation changed. Refresh the schedule and try again.',
          );
        }

        let next: SlotEntry | undefined;
        if (input.action === 'reserve' || input.action === 'assign') {
          let multiShift = false;
          if (input.action === 'reserve') {
            if (band === '30' && mode === 'phone') {
              throw new HttpsError(
                'failed-precondition',
                'Phone is not available on 30 m.',
              );
            }
            checkShiftNotEnded(slotTime);
            const approval = isDocumentId(actorUid)
              ? (
                  await transaction.get(
                    eventRef.collection('approvals').doc(actorUid),
                  )
                ).data()
              : undefined;
            if (approval?.status !== 'Approved') {
              throw new HttpsError(
                'permission-denied',
                'You need approval for this event.',
              );
            }
            multiShift = approval.multiShift === true;
          }
          const profile = isDocumentId(targetUid)
            ? (
                await transaction.get(
                  firestore.collection('users').doc(targetUid),
                )
              ).data()
            : undefined;
          const callsign = displayCallsign(profile?.callsign);
          if (input.action === 'reserve') {
            if (!callsign) {
              throw new HttpsError(
                'failed-precondition',
                'Add a valid callsign to your profile before booking.',
              );
            }
            const conflict = reservationConflict(
              { band, mode },
              actorUid,
              multiShift,
              Object.values(entries),
            );
            if (conflict) {
              throw new HttpsError(
                'failed-precondition',
                formatReservationConflict(conflict),
              );
            }
          }
          next = {
            band,
            mode,
            reservedBy: targetUid,
            reservationVersion: version,
            ...(callsign ? { callsign } : {}),
          };
          entries[input.shiftId] = next;
        } else {
          // Empty clears/cancels with a matching version don't mutate state.
          if (!previous) return { reservationVersion: currentVersion };
          if (input.action === 'cancel') {
            if (previous.reservedBy !== actorUid) {
              throw new HttpsError(
                'permission-denied',
                'You can only cancel your own reservation.',
              );
            }
            // Owners may cancel even if their approval or profile changed.
            checkShiftNotEnded(slotTime);
          }
          delete entries[input.shiftId];
        }

        transaction.update(slotRef, { entries });
        transaction.update(shiftRef, {
          reservedBy: next?.reservedBy ?? null,
          reservedDetails: next
            ? next.callsign
              ? { callsign: next.callsign }
              : {}
            : null,
          reservationVersion: version,
        });
        if (adminAction) {
          transaction.create(auditRef, {
            action: input.action,
            actorUid,
            targetUid: next?.reservedBy ?? previous.reservedBy,
            shiftId: input.shiftId,
            slotStartUtcMillis: slotTime,
            previous: previous ?? null,
            next: next ?? null,
            previousVersion: currentVersion,
            reservationVersion: version,
            time: FieldValue.serverTimestamp(),
          });
        }
        return { reservationVersion: version };
      });
    } catch (error) {
      // Firestore's gRPC ABORTED status after exhausting transaction retries.
      if ((error as { code?: unknown }).code === 10) {
        throw new HttpsError(
          'aborted',
          'The slot is busy. Refresh the schedule and try again.',
        );
      }
      throw error;
    }
  },
);

function checkShiftNotEnded(slotStartMs: number): void {
  if (slotStartMs + TWO_HOURS_IN_MS <= Date.now()) {
    throw new HttpsError('failed-precondition', 'This shift has ended.');
  }
}
