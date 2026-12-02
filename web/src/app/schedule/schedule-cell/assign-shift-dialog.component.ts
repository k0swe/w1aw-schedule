import { Component, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButton } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule } from '@angular/material/dialog';
import { MatFormField, MatInput, MatLabel } from '@angular/material/input';

@Component({
  selector: 'kel-assign-shift-dialog',
  imports: [
    FormsModule,
    MatButton,
    MatDialogModule,
    MatFormField,
    MatInput,
    MatLabel,
  ],
  template: `
    <h2 mat-dialog-title>
      {{ data.booked ? 'Replace reservation' : 'Assign shift' }}
    </h2>
    <mat-dialog-content>
      <p>{{ data.shiftLabel }}</p>
      <p>This assignment bypasses the self-service reservation policy.</p>
      @if (data.booked) {
        <p>This will replace the existing reservation for this shift.</p>
      }
      @if (data.callsign) {
        <p>
          Assign to <strong>{{ data.callsign }}</strong>.
        </p>
      } @else {
        <mat-form-field>
          <mat-label>Operator Firebase UID</mat-label>
          <input matInput [(ngModel)]="uid" maxlength="128" />
        </mat-form-field>
      }
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button mat-dialog-close>Cancel</button>
      <button
        mat-flat-button
        [disabled]="!uid.trim()"
        [mat-dialog-close]="uid.trim()"
      >
        {{ data.booked ? 'Replace' : 'Assign' }}
      </button>
    </mat-dialog-actions>
  `,
})
export class AssignShiftDialogComponent {
  data: {
    uid?: string;
    callsign?: string;
    booked: boolean;
    shiftLabel: string;
  } = inject(MAT_DIALOG_DATA);
  uid = this.data.uid ?? '';
}
