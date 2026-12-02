import * as admin from 'firebase-admin';
import { Timestamp } from 'firebase-admin/firestore';
import { HttpsError, onCall } from 'firebase-functions/v2/https';
import {
  BAND_MODE_PAIR,
  CreateEventResult,
  EventInfo,
  SUPER_ADMIN_ID,
  TWO_HOURS_IN_MS,
  UNIQUE_BAND_AND_MODE,
} from 'w1aw-schedule-shared';

/** Validate untrusted callable input and construct only supported event fields. */
export function parseEventInput(data: unknown): EventInfo {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new HttpsError('invalid-argument', 'Event details are required.');
  }
  const input = data as Record<string, unknown>;
  const text = (field: string, maxLength = 200): string => {
    const value = input[field];
    if (
      typeof value !== 'string' ||
      !value.trim() ||
      value.trim().length > maxLength
    ) {
      throw new HttpsError(
        'invalid-argument',
        `${field} is required (maximum ${maxLength} characters).`,
      );
    }
    return value.trim();
  };

  const slug = text('slug', 100);
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
    throw new HttpsError(
      'invalid-argument',
      'Slug must contain lowercase letters, numbers, and single hyphens between words.',
    );
  }
  const timeZoneId = text('timeZoneId', 100);
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timeZoneId }).format();
  } catch {
    throw new HttpsError(
      'invalid-argument',
      'A valid IANA timezone is required.',
    );
  }

  const timestamp = (field: string): Timestamp => {
    const value = input[field];
    if (
      typeof value !== 'number' ||
      !Number.isSafeInteger(value) ||
      value % 60000 !== 0
    ) {
      throw new HttpsError(
        'invalid-argument',
        `${field} must be a UTC timestamp with minute precision.`,
      );
    }
    try {
      return Timestamp.fromMillis(value);
    } catch {
      throw new HttpsError(
        'invalid-argument',
        `${field} is outside the supported date range.`,
      );
    }
  };
  const startTime = timestamp('startTime');
  const endBoundary = timestamp('endTime');
  // The schedule grid uses 00:00, 02:00, ... UTC, not event-relative slots.
  if (startTime.toMillis() % TWO_HOURS_IN_MS !== 0) {
    throw new HttpsError(
      'invalid-argument',
      'Start time must be on a two-hour UTC boundary (00:00, 02:00, etc.).',
    );
  }
  const duration = endBoundary.toMillis() - startTime.toMillis();
  if (duration <= 0 || duration % TWO_HOURS_IN_MS !== 0) {
    throw new HttpsError(
      'invalid-argument',
      'End time must be after start time by a whole number of two-hour shifts.',
    );
  }

  if (
    !Array.isArray(input.admins) ||
    input.admins.length > 100 ||
    input.admins.some(
      (uid) =>
        typeof uid !== 'string' ||
        !uid.trim() ||
        uid.trim().length > 128 ||
        uid.includes('/'),
    )
  ) {
    throw new HttpsError(
      'invalid-argument',
      'Admins must be a list of at most 100 Firebase user IDs.',
    );
  }
  // Keep the super-admin able to manage approvals for every event they create.
  const admins = [
    ...new Set([
      SUPER_ADMIN_ID,
      ...input.admins.map((uid: string) => uid.trim()),
    ]),
  ];
  const event: EventInfo = {
    name: text('name'),
    slug,
    coordinatorName: text('coordinatorName'),
    coordinatorCallsign: text('coordinatorCallsign', 30).toUpperCase(),
    eventCallsign: text('eventCallsign', 30).toUpperCase(),
    admins,
    startTime,
    // Existing readers expect an inclusive end, not the next slot boundary.
    endTime: Timestamp.fromMillis(endBoundary.toMillis() - 1000),
    timeZoneId,
  };
  if (input.googleCalendarId !== undefined && input.googleCalendarId !== '') {
    event.googleCalendarId = text('googleCalendarId', 500);
  }
  const policy = input.reservationPolicy;
  if (policy !== undefined) {
    if (policy !== BAND_MODE_PAIR && policy !== UNIQUE_BAND_AND_MODE) {
      throw new HttpsError('invalid-argument', 'Unknown reservation policy.');
    }
    event.reservationPolicy = policy;
  }
  return event;
}

export const createEvent = onCall(
  async (request): Promise<CreateEventResult> => {
    if (!request.auth) {
      throw new HttpsError('unauthenticated', 'Sign in to create an event.');
    }
    if (request.auth.uid !== SUPER_ADMIN_ID) {
      throw new HttpsError(
        'permission-denied',
        'Only the super-admin can create events.',
      );
    }
    const event = parseEventInput(request.data);
    const events = admin.firestore().collection('events');
    // A deterministic ID protects against concurrent requests for the same slug.
    // Also check legacy events, whose document IDs may differ from their slugs.
    const ref = events.doc(event.slug);
    await admin.firestore().runTransaction(async (transaction) => {
      const existing = await transaction.get(ref);
      const matchingSlug = await transaction.get(
        events.where('slug', '==', event.slug).limit(1),
      );
      if (existing.exists || !matchingSlug.empty) {
        throw new HttpsError(
          'already-exists',
          'An event with this slug already exists. Choose a different slug.',
        );
      }
      transaction.create(ref, event);
    });
    return { eventId: ref.id, slug: event.slug };
  },
);
