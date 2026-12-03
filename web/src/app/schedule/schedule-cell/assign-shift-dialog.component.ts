import { Component, inject } from '@angular/core';
import { MatButton } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule } from '@angular/material/dialog';

@Component({
  selector: 'kel-assign-shift-dialog',
  imports: [MatButton, MatDialogModule],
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
      <p>
        Assign to <strong>{{ data.callsign }}</strong>.
      </p>
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button mat-dialog-close>Cancel</button>
      <button mat-flat-button [mat-dialog-close]="true">
        {{ data.booked ? 'Replace' : 'Assign' }}
      </button>
    </mat-dialog-actions>
  `,
})
export class AssignShiftDialogComponent {
  data: {
    callsign: string;
    booked: boolean;
    shiftLabel: string;
  } = inject(MAT_DIALOG_DATA);
}
