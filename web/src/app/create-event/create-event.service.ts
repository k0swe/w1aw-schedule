import { Injectable, inject } from '@angular/core';
import { httpsCallable } from 'firebase/functions';
import { CreateEventInput, CreateEventResult } from 'w1aw-schedule-shared';

import { FUNCTIONS } from '../firebase-rxjs';

@Injectable({ providedIn: 'root' })
export class CreateEventService {
  private createEventFn = httpsCallable<CreateEventInput, CreateEventResult>(
    inject(FUNCTIONS),
    'createEvent',
  );

  async createEvent(event: CreateEventInput): Promise<CreateEventResult> {
    return (await this.createEventFn(event)).data;
  }
}
