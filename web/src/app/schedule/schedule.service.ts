import { Injectable, inject } from '@angular/core';
import {
  Firestore,
  Timestamp,
  collection,
  doc,
  query,
  updateDoc,
  where,
} from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { Observable, defer, from, of } from 'rxjs';
import { catchError, map, switchMap } from 'rxjs/operators';
import {
  ReservationBatchRequest,
  ReservationBatchResult,
  ReservationRequest,
  Shift,
  shiftId,
} from 'w1aw-schedule-shared';

import { AuthenticationService } from '../authentication/authentication.service';
import { FUNCTIONS, collectionData, docData } from '../firebase-rxjs';
import { UserSettings } from '../user-settings/user-settings.service';

@Injectable({
  providedIn: 'root',
})
export class ScheduleService {
  private firestore = inject(Firestore);
  private functions = inject(FUNCTIONS);
  private authenticationService = inject(AuthenticationService);

  private removeUndefinedValues<T extends object>(value: T): T {
    return Object.fromEntries(
      Object.entries(value).filter(([, entry]) => entry !== undefined),
    ) as T;
  }

  public findShift(
    time: Date,
    band: string,
    mode: string,
    eventId: string,
  ): Observable<Shift | undefined> {
    const ts = Timestamp.fromDate(time);
    const sid = shiftId({ time: ts, band, mode, reservedBy: null });
    const eventsDocRef = doc(this.firestore, 'events', eventId, 'shifts', sid);
    return docData(eventsDocRef) as Observable<Shift | undefined>;
  }

  reserveShift(
    shiftToUpdate: Shift,
    userId: string,
    userDetails: UserSettings,
    eventId: string,
  ): Observable<void> {
    return this.authenticationService.userIsAdmin(eventId).pipe(
      switchMap((isAdmin) => {
        if (!!shiftToUpdate.reservedBy && !isAdmin) {
          // trying to take someone else's shift?
          return of(undefined);
        }
        const sid = shiftId({
          time: shiftToUpdate.time,
          band: shiftToUpdate.band,
          mode: shiftToUpdate.mode,
        });
        const eventsDocRef = doc(
          this.firestore,
          'events',
          eventId,
          'shifts',
          sid,
        );
        const reservationUpdate = {
          reservedBy: userId,
          reservedDetails: this.removeUndefinedValues(userDetails),
        };

        return from(
          updateDoc(eventsDocRef, reservationUpdate).then(() => undefined),
        ).pipe(
          catchError((error) => {
            console.error(
              'Error reserving shift (shift may not exist):',
              error,
            );
            return of(undefined);
          }),
        );
      }),
    );
  }

  cancelShift(
    shiftToUpdate: Shift,
    userId: string,
    eventId: string,
  ): Observable<void> {
    return this.authenticationService.userIsAdmin(eventId).pipe(
      switchMap((isAdmin) => {
        if (shiftToUpdate.reservedBy !== userId && !isAdmin) {
          // trying to cancel someone else's shift?
          return of(undefined);
        }
        const sid = shiftId({
          time: shiftToUpdate.time,
          band: shiftToUpdate.band,
          mode: shiftToUpdate.mode,
        });
        const eventsDocRef = doc(
          this.firestore,
          'events',
          eventId,
          'shifts',
          sid,
        );
        const updateData = { reservedBy: null, reservedDetails: null };

        return from(updateDoc(eventsDocRef, updateData).then(() => undefined));
      }),
    );
  }

  mutateReservation(request: ReservationRequest): Observable<void> {
    return defer(() =>
      httpsCallable<ReservationRequest, unknown>(
        this.functions,
        'mutateReservation',
      )(request),
    ).pipe(map(() => undefined));
  }

  editReservations(
    request: ReservationBatchRequest,
  ): Observable<ReservationBatchResult> {
    return defer(() =>
      httpsCallable<ReservationBatchRequest, ReservationBatchResult>(
        this.functions,
        'mutateReservation',
      )(request),
    ).pipe(map(({ data }) => data));
  }

  findDayShifts(eventId: string, start: Date, end: Date): Observable<Shift[]> {
    return collectionData(
      query(
        collection(this.firestore, 'events', eventId, 'shifts'),
        where('time', '>=', Timestamp.fromDate(start)),
        where('time', '<', Timestamp.fromDate(end)),
      ),
    ) as Observable<Shift[]>;
  }

  findUserShifts(uid: string, eventId: string): Observable<Shift[]> {
    const eventsShiftsCol = collection(
      this.firestore,
      'events',
      eventId,
      'shifts',
    );
    const eventsQuery = query(eventsShiftsCol, where('reservedBy', '==', uid));

    return collectionData(eventsQuery) as Observable<Shift[]>;
  }
}
