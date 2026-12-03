import { AsyncPipe } from '@angular/common';
import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  OnDestroy,
  input,
  signal,
  viewChildren,
} from '@angular/core';
import {
  MatCell,
  MatCellDef,
  MatColumnDef,
  MatHeaderCell,
  MatHeaderCellDef,
  MatTable,
} from '@angular/material/table';
import { BANDS, MODES } from 'w1aw-schedule-shared';

import { ScheduleCellComponent } from './schedule-cell/schedule-cell.component';
import type { ScheduleComponent } from './schedule.component';

@Component({
  selector: 'kel-reservation-grid',
  templateUrl: './reservation-grid.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    AsyncPipe,
    MatCell,
    MatCellDef,
    MatColumnDef,
    MatHeaderCell,
    MatHeaderCellDef,
    ScheduleCellComponent,
  ],
  host: { style: 'display: contents' },
})
export class ReservationGridComponent implements AfterViewInit, OnDestroy {
  readonly table = input.required<MatTable<Date>>();
  readonly context = input.required<ScheduleComponent['gridContext']>();
  readonly registered = signal(false);
  private readonly columns = viewChildren(MatColumnDef);
  readonly BANDS = BANDS;
  readonly MODES = MODES;

  ngAfterViewInit(): void {
    for (const column of this.columns()) this.table().addColumnDef(column);
    queueMicrotask(() => this.registered.set(true));
  }

  ngOnDestroy(): void {
    for (const column of this.columns()) this.table().removeColumnDef(column);
  }
}
